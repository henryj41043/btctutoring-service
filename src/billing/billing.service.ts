import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { BillingModel } from '../models/billing.model';
import {
  AmountOverrideRequest,
  BillingRecord,
} from '../models/billing-record.model';

@Injectable()
export class BillingService {
  /** Deterministic id so a contact's period record is idempotently upsertable. */
  static recordId(
    contactId: string,
    periodStart: string,
    payerId?: string,
  ): string {
    const family = `${contactId}#${periodStart}`;
    return payerId ? `${family}#${payerId}` : family;
  }

  /** Frozen statements and job locks share the table but are not records. */
  private static isRecord(item: unknown): boolean {
    const row = item as { id?: string; contact_id?: string };
    return (
      !`${row?.id ?? ''}`.startsWith('stmt#') && row?.contact_id !== 'lock'
    );
  }

  async getBillingRecords() {
    return BillingModel.scan()
      .all()
      .exec()
      .then((records) =>
        (records as unknown[]).filter((r) => BillingService.isRecord(r)),
      )
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  async getBillingRecordsByContact(contactId: string) {
    return BillingModel.scan({ contact_id: { eq: contactId } })
      .all()
      .exec()
      .then((records) =>
        (records as unknown[]).filter((r) => BillingService.isRecord(r)),
      )
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  async getBillingRecordsByPeriod(periodStart: string) {
    return BillingModel.scan({ period_start: { eq: periodStart } })
      .all()
      .exec()
      .then((records) => records)
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /** All of a month's records (both the 1st and 15th periods) in one call. */
  async getBillingRecordsByMonth(month: string) {
    return BillingModel.scan()
      .where('period_start')
      .beginsWith(month)
      .all()
      .exec()
      .then((records) => records)
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /** Deterministic id of a family's frozen statement for a month ('YYYY-MM'). */
  static statementId(contactId: string, month: string): string {
    return `stmt#${contactId}#${month}`;
  }

  /** The stored (frozen) statements of a month, as the JSON they were written with. */
  async getFrozenStatements(month: string): Promise<string[]> {
    return BillingModel.scan({ statement_month: { eq: month } })
      .all()
      .exec()
      .then((items) =>
        (items as unknown as { statement?: string }[])
          .map((i) => i.statement)
          .filter((s): s is string => typeof s === 'string' && s.length > 0),
      )
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /**
   * Stores a frozen statement only if the family has none for that month
   * (conditional create): a closed month is written once and never rewritten.
   * Returns whether a new statement was written.
   */
  async createFrozenStatementIfAbsent(item: {
    contact_id: string;
    month: string;
    frozen_at: string;
    legacy?: boolean;
    statement: string;
  }): Promise<boolean> {
    const attributes: Record<string, unknown> = {
      id: BillingService.statementId(item.contact_id, item.month),
      contact_id: item.contact_id,
      statement_month: item.month,
      frozen_at: item.frozen_at,
      statement: item.statement,
    };
    if (item.legacy) attributes.legacy = true;
    return BillingModel.create(attributes)
      .then(() => true)
      .catch((error: Error) => {
        if (BillingService.isAlreadyExists(error)) return false;
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /**
   * Replaces a family's frozen statement for a month (or writes it when
   * absent): the admin's re-freeze after a billing-rule change.
   */
  async replaceFrozenStatement(item: {
    contact_id: string;
    month: string;
    frozen_at: string;
    statement: string;
  }): Promise<void> {
    await BillingModel.create(
      {
        id: BillingService.statementId(item.contact_id, item.month),
        contact_id: item.contact_id,
        statement_month: item.month,
        frozen_at: item.frozen_at,
        statement: item.statement,
      },
      { overwrite: true },
    ).catch((error: Error) => {
      Logger.error(error.message, error);
      return Promise.reject(error);
    });
  }

  /** True if a dynamoose error is the conditional "item already exists" failure. */
  private static isAlreadyExists(error: unknown): boolean {
    const e = error as { name?: string; message?: string };
    const name: string = e?.name ?? '';
    const message: string = e?.message ?? '';
    return (
      name === 'ConditionalCheckFailedException' ||
      /already exists|ConditionalCheckFailed/i.test(message)
    );
  }

  /**
   * Creates a billing record only if one doesn't already exist for the period
   * (a conditional create on the deterministic id). Used by auto-renew so it
   * never clobbers a record an admin has already marked paid. Returns whether a
   * new record was written.
   */
  async createBillingRecordIfAbsent(
    record: BillingRecord,
  ): Promise<{ id: string; created: boolean }> {
    const id = BillingService.recordId(record.contact_id, record.period_start);
    return BillingModel.create({
      id,
      contact_id: record.contact_id,
      period_start: record.period_start,
      cycle: record.cycle,
      amount: record.amount,
      paid: record.paid,
    })
      .then(() => ({ id, created: true }))
      .catch((error: Error) => {
        if (BillingService.isAlreadyExists(error)) {
          return { id, created: false };
        }
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /**
   * Acquires a once-per-key lock via a conditional create on a sentinel item, so
   * a scheduled job runs at most once even across multiple ECS tasks. Returns
   * true if this caller won the lock. The sentinel uses contact_id 'lock' so the
   * Billing page (which joins records to real contacts) ignores it.
   */
  async acquireLock(lockId: string): Promise<boolean> {
    return BillingModel.create({
      id: lockId,
      contact_id: 'lock',
      period_start: lockId,
      cycle: 'lock',
      amount: 0,
      paid: true,
    })
      .then(() => true)
      .catch((error: Error) => {
        if (BillingService.isAlreadyExists(error)) {
          return false;
        }
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /**
   * Deletes a lock sentinel (used by the daily horizon fill to drop the
   * previous day's key so lock rows never accumulate). Best effort: a failure
   * is logged, never surfaced — the lock's job is already done.
   */
  async releaseLock(lockId: string): Promise<void> {
    await BillingModel.delete({ id: lockId }).catch((error: Error) => {
      Logger.error(`Failed to release lock ${lockId}: ${error.message}`, error);
    });
  }

  /**
   * Creates or overwrites a contact's billing record for a period. The full
   * intended state (amount + paid status) is supplied by the caller; the
   * deterministic id makes this a safe PutItem upsert. With a `payer_id` it is
   * that extra parent's payment; the main parent's is the family's own record.
   */
  async upsertBillingRecord(record: BillingRecord) {
    const payerId =
      record.payer_id === record.contact_id ? undefined : record.payer_id;
    if (payerId && typeof record.amount_override === 'number') {
      throw new BadRequestException(
        'An override is set on the family’s amount.',
      );
    }
    const id = BillingService.recordId(
      record.contact_id,
      record.period_start,
      payerId,
    );
    const attributes: Record<string, unknown> = {
      id,
      contact_id: record.contact_id,
      payer_id: payerId,
      period_start: record.period_start,
      cycle: record.cycle,
      amount: record.amount,
      paid: record.paid,
      paid_date: record.paid_date,
      invoice_number: record.invoice_number,
      // A PutItem replaces the whole item, so callers must carry the
      // override they loaded (the Billing page does); a missing/null value
      // is stripped rather than written as null (dynamoose rejects null).
      amount_override: record.amount_override,
    };
    for (const key of Object.keys(attributes)) {
      if (attributes[key] === undefined || attributes[key] === null) {
        delete attributes[key];
      }
    }
    const model = new BillingModel(attributes);
    return model
      .save()
      .then(() => Promise.resolve({ id, message: 'Billing record saved.' }))
      .catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
  }

  /**
   * Sets or clears an admin's per-period amount override (client request
   * 2026-09: "No charge" = 0, or a custom amount). Touches ONLY the override
   * on an existing record — paid state, paid date and the derived snapshot
   * stay as they are — and creates a minimal unpaid record when none exists
   * yet (an override may be set before any paid toggle or cron run). Clearing
   * a never-recorded period is a no-op.
   */
  async setAmountOverride(
    request: AmountOverrideRequest,
  ): Promise<{ id: string; message: string }> {
    const override = request.amount_override;
    if (
      override !== null &&
      (typeof override !== 'number' ||
        !Number.isFinite(override) ||
        override < 0)
    ) {
      throw new BadRequestException(
        'amount_override must be a non-negative number, or null to clear.',
      );
    }
    if (!request.contact_id || !request.period_start) {
      throw new BadRequestException(
        'contact_id and period_start are required.',
      );
    }
    const id = BillingService.recordId(
      request.contact_id,
      request.period_start,
    );
    const existing = (await BillingModel.get(id).catch((error: Error) => {
      Logger.error(error.message, error);
      return Promise.reject(error);
    })) as unknown as BillingRecord | undefined;

    if (!existing) {
      if (override === null) {
        return { id, message: 'No billing record to clear.' };
      }
      await BillingModel.create({
        id,
        contact_id: request.contact_id,
        period_start: request.period_start,
        cycle: request.cycle,
        amount: override,
        paid: false,
        amount_override: override,
      }).catch((error: Error) => {
        Logger.error(error.message, error);
        return Promise.reject(error);
      });
      return { id, message: 'Billing override saved.' };
    }

    const update =
      override === null
        ? { $REMOVE: ['amount_override'] }
        : { $SET: { amount_override: override } };
    await BillingModel.update({ id }, update).catch((error: Error) => {
      Logger.error(error.message, error);
      return Promise.reject(error);
    });
    return {
      id,
      message:
        override === null
          ? 'Billing override cleared.'
          : 'Billing override saved.',
    };
  }
}
