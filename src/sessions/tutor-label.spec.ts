import { labelTutors, tutorLabels } from './tutor-label';

const staff = (id: string, first_name?: string, last_name?: string) => ({
  id,
  first_name,
  last_name,
  status: 'Staff',
});
const former = (id: string, first_name?: string, last_name?: string) => ({
  ...staff(id, first_name, last_name),
  status: 'Former Staff',
});

describe('tutorLabels', () => {
  it('shows a first name on its own when no other current staff member has it', () => {
    const labels = tutorLabels([
      staff('t-1', 'Casey', 'Lee'),
      staff('t-2', 'Jordan', 'Reed'),
    ]);
    expect(labels.get('t-1')).toBe('Casey');
    expect(labels.get('t-2')).toBe('Jordan');
  });

  it('adds the last initial for two current staff with one first name', () => {
    const labels = tutorLabels([
      staff('t-1', 'Casey', 'Lee'),
      staff('t-2', 'Casey', 'Reed'),
      staff('t-3', 'Jordan', 'King'),
    ]);
    expect(labels.get('t-1')).toBe('Casey L.');
    expect(labels.get('t-2')).toBe('Casey R.');
    expect(labels.get('t-3')).toBe('Jordan');
  });

  it('matches first names whatever their case or padding', () => {
    const labels = tutorLabels([
      staff('t-1', ' casey ', ' lee '),
      staff('t-2', 'Casey', 'Reed'),
    ]);
    expect(labels.get('t-1')).toBe('casey L.');
    expect(labels.get('t-2')).toBe('Casey R.');
  });

  it('writes the whole last name when the initials are the same too', () => {
    const labels = tutorLabels([
      staff('t-1', 'Casey', 'Lee'),
      staff('t-2', 'Casey', 'Long'),
      staff('t-3', 'Casey', 'Reed'),
    ]);
    expect(labels.get('t-1')).toBe('Casey Lee');
    expect(labels.get('t-2')).toBe('Casey Long');
    expect(labels.get('t-3')).toBe('Casey R.');
  });

  it('leaves a shared first name bare for someone without a last name', () => {
    const labels = tutorLabels([
      staff('t-1', 'Casey'),
      staff('t-2', 'Casey', 'Reed'),
    ]);
    expect(labels.get('t-1')).toBe('Casey');
    expect(labels.get('t-2')).toBe('Casey R.');
  });

  it('marks someone who left when a current staff member has their first name, and only them', () => {
    const labels = tutorLabels([
      former('t-1', 'Casey', 'Lee'),
      staff('t-2', 'Casey', 'Reed'),
    ]);
    expect(labels.get('t-1')).toBe('Casey L.');
    expect(labels.get('t-2')).toBe('Casey');
  });

  it('does not tell two people apart who have both left', () => {
    const labels = tutorLabels([
      former('t-1', 'Casey', 'Lee'),
      former('t-2', 'Casey', 'Reed'),
    ]);
    expect(labels.get('t-1')).toBe('Casey');
    expect(labels.get('t-2')).toBe('Casey');
  });

  it('leaves out anyone without an id or a first name', () => {
    const labels = tutorLabels([
      staff('', 'Casey', 'Lee'),
      staff('t-2', '  ', 'Reed'),
      staff('t-3', undefined, 'King'),
    ]);
    expect(labels.size).toBe(0);
  });
});

describe('labelTutors', () => {
  const labels = new Map([['t-1', 'Casey L.']]);

  it('replaces the stored name with the label of the tutor', () => {
    const sessions = [{ id: 's-1', tutor_id: 't-1', tutor_name: 'Old' }];
    expect(labelTutors(sessions, labels)).toBe(sessions);
    expect(sessions[0].tutor_name).toBe('Casey L.');
  });

  it('keeps the stored name of a tutor who is not known', () => {
    const sessions = [
      { id: 's-1', tutor_id: 't-gone', tutor_name: 'Stored' },
      { id: 's-2', tutor_name: 'Nobody' },
    ];
    labelTutors(sessions, labels);
    expect(sessions.map((s) => s.tutor_name)).toEqual(['Stored', 'Nobody']);
  });
});
