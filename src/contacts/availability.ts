import { BadRequestException } from '@nestjs/common';
import { AvailabilityBlock } from '../models/contact.model';

/** The weekday names an availability block may carry. */
export const AVAILABILITY_WEEKDAYS = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
];

/** More blocks than anyone needs; refuses a runaway payload. */
export const MAX_AVAILABILITY_BLOCKS = 30;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Validates the availability a tutor saves for themselves and returns a
 * clean copy holding only the known fields. The admin route trusts the
 * admin form; this one is written by every tutor, so each block is checked:
 * at least one real weekday, 'HH:mm' times, and a start before the end.
 * An empty list is valid and clears the availability.
 */
export function cleanAvailability(input: unknown): AvailabilityBlock[] {
  if (!Array.isArray(input)) {
    throw new BadRequestException('availability must be a list.');
  }
  if (input.length > MAX_AVAILABILITY_BLOCKS) {
    throw new BadRequestException(
      `availability can hold at most ${MAX_AVAILABILITY_BLOCKS} blocks.`,
    );
  }
  return (input as unknown[]).map((raw, index) => {
    const block = (raw ?? {}) as Partial<AvailabilityBlock>;
    const label = `Availability ${index + 1}`;
    const days: unknown = block.days;
    if (
      !Array.isArray(days) ||
      days.length === 0 ||
      !days.every((d) => AVAILABILITY_WEEKDAYS.includes(d as string))
    ) {
      throw new BadRequestException(`${label} needs at least one weekday.`);
    }
    const start: unknown = block.start_time;
    const end: unknown = block.end_time;
    if (
      typeof start !== 'string' ||
      typeof end !== 'string' ||
      !TIME.test(start) ||
      !TIME.test(end)
    ) {
      throw new BadRequestException(`${label} needs a start and an end time.`);
    }
    if (start >= end) {
      throw new BadRequestException(`${label} must start before it ends.`);
    }
    // Each weekday once, in the order given.
    return {
      days: [...new Set(days as string[])],
      start_time: start,
      end_time: end,
    };
  });
}
