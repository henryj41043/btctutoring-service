/**
 * The name a session shows for its tutor.
 *
 * A session stores a copy of the tutor's name from the day it was created,
 * so a later rename never reached it. Readers now take the name from the
 * tutor's contact instead; the stored copy is only what is shown when that
 * contact is gone.
 *
 * Staff are known by their first name. When two current staff share one,
 * each gets the initial of their last name ("Casey L.", "Casey R."), or the
 * whole last name when the initials match too.
 */

/** The contact fields the label is built from. */
export interface StaffName {
  id?: string;
  first_name?: string;
  last_name?: string;
  status?: string;
}

/** Contacts on the hiring side: applicants, staff and former staff. */
export const STAFF_SERVICE = 'Hiring';
/** The status of someone who works here now. */
export const CURRENT_STAFF_STATUS = 'Staff';

const clean = (value?: string): string => (value ?? '').trim();
const sameName = (a?: string, b?: string): boolean =>
  clean(a).toLowerCase() === clean(b).toLowerCase();
const initialOf = (lastName?: string): string =>
  clean(lastName).charAt(0).toUpperCase();

/**
 * Display names by contact id. Someone is told apart only from the CURRENT
 * staff who share their first name, so a person who has left never changes
 * how the people working here are shown. Contacts without an id or a first
 * name are left out.
 */
export function tutorLabels(people: StaffName[]): Map<string, string> {
  const current = people.filter((p) => p.status === CURRENT_STAFF_STATUS);
  const labels = new Map<string, string>();
  for (const person of people) {
    const first = clean(person.first_name);
    if (!person.id || !first) continue;
    const namesakes = current.filter(
      (other) =>
        other.id !== person.id && sameName(other.first_name, person.first_name),
    );
    const last = clean(person.last_name);
    if (namesakes.length === 0 || !last) {
      labels.set(person.id, first);
      continue;
    }
    const initial = initialOf(last);
    const initialTaken = namesakes.some(
      (other) => initialOf(other.last_name) === initial,
    );
    labels.set(
      person.id,
      initialTaken ? `${first} ${last}` : `${first} ${initial}.`,
    );
  }
  return labels;
}

/**
 * Puts each session's tutor label in `tutor_name`, in place. A tutor who is
 * not in `labels` keeps the name stored with the session.
 */
export function labelTutors<
  T extends { tutor_id?: string; tutor_name?: string },
>(sessions: T[], labels: Map<string, string>): T[] {
  for (const session of sessions) {
    const label = session.tutor_id ? labels.get(session.tutor_id) : undefined;
    if (label) session.tutor_name = label;
  }
  return sessions;
}
