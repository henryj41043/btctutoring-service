import {
  AVAILABILITY_WEEKDAYS,
  MAX_AVAILABILITY_BLOCKS,
  cleanAvailability,
} from './availability';

const block = (over: Record<string, unknown> = {}) => ({
  days: ['MONDAY', 'WEDNESDAY'],
  start_time: '16:00',
  end_time: '20:30',
  ...over,
});

describe('cleanAvailability', () => {
  it('returns a clean copy holding only the known fields', () => {
    const out = cleanAvailability([
      { ...block(), hourly_rate: 99, id: 'other' },
    ]);
    expect(out).toEqual([
      { days: ['MONDAY', 'WEDNESDAY'], start_time: '16:00', end_time: '20:30' },
    ]);
  });

  it('accepts an empty list (clears the availability)', () => {
    expect(cleanAvailability([])).toEqual([]);
  });

  it('accepts every weekday, the first and the last minute of the day', () => {
    const out = cleanAvailability([
      block({
        days: AVAILABILITY_WEEKDAYS,
        start_time: '00:00',
        end_time: '23:59',
      }),
    ]);
    expect(out[0].days).toEqual(AVAILABILITY_WEEKDAYS);
    expect(out[0].days).toHaveLength(7);
    expect(out[0].start_time).toBe('00:00');
    expect(out[0].end_time).toBe('23:59');
  });

  it('keeps each weekday once, in the order given', () => {
    const out = cleanAvailability([
      block({ days: ['FRIDAY', 'MONDAY', 'FRIDAY'] }),
    ]);
    expect(out[0].days).toEqual(['FRIDAY', 'MONDAY']);
  });

  it.each([[undefined], [null], ['MONDAY'], [{ days: [] }], [7]])(
    'refuses %p: not a list',
    (input) => {
      expect(() => cleanAvailability(input)).toThrow(
        'availability must be a list.',
      );
    },
  );

  it('refuses more blocks than the limit, and accepts exactly the limit', () => {
    const full = Array.from({ length: MAX_AVAILABILITY_BLOCKS }, () => block());
    expect(cleanAvailability(full)).toHaveLength(MAX_AVAILABILITY_BLOCKS);
    expect(MAX_AVAILABILITY_BLOCKS).toBe(30);
    expect(() => cleanAvailability([...full, block()])).toThrow(
      'availability can hold at most 30 blocks.',
    );
  });

  it.each([
    ['no days', { days: [] }],
    ['days not a list', { days: 'MONDAY' }],
    ['days missing', { days: undefined }],
    ['an unknown weekday', { days: ['MONDAY', 'Funday'] }],
    ['a lowercase weekday', { days: ['monday'] }],
    ['a non-string day', { days: [1] }],
  ])('refuses a block with %s', (_name, over) => {
    expect(() => cleanAvailability([block(), block(over)])).toThrow(
      'Availability 2 needs at least one weekday.',
    );
  });

  it.each([
    ['a missing start', { start_time: undefined }],
    ['a missing end', { end_time: undefined }],
    ['a numeric start', { start_time: 900 }],
    ['a numeric end', { end_time: 1700 }],
    ['an hour past 23', { start_time: '24:00' }],
    ['a minute past 59', { end_time: '17:60' }],
    ['a single-digit hour', { start_time: '9:00' }],
    ['seconds', { end_time: '17:00:00' }],
    ['text around the time', { start_time: 'x09:00' }],
    ['text after the time', { end_time: '17:00x' }],
  ])('refuses a block with %s', (_name, over) => {
    expect(() => cleanAvailability([block(over)])).toThrow(
      'Availability 1 needs a start and an end time.',
    );
  });

  it.each([
    ['equal to', '16:00'],
    ['before', '09:30'],
  ])('refuses an end %s the start', (_name, end) => {
    expect(() => cleanAvailability([block({ end_time: end })])).toThrow(
      'Availability 1 must start before it ends.',
    );
  });

  it('accepts an end one minute after the start', () => {
    expect(
      cleanAvailability([block({ start_time: '16:00', end_time: '16:01' })]),
    ).toHaveLength(1);
  });

  it.each([[null], [undefined], ['x'], [5]])(
    'refuses a block that is %p',
    (raw) => {
      expect(() => cleanAvailability([raw])).toThrow(
        'Availability 1 needs at least one weekday.',
      );
    },
  );
});
