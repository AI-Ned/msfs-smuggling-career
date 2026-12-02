import { describe, expect, it } from 'vitest';
import { EFB_DEFAULT_PORT, EFB_PORT_RANGE, efbPortOrDefault, parseEfbPortSetting } from '../src/index';

// The EFB port rule shared by the desktop's Settings → EFB and the tablet's LINK view.

describe('parseEfbPortSetting', () => {
  it('1024 to 65535, as a number or a string of digits (edges included)', () => {
    expect(EFB_PORT_RANGE).toEqual({ min: 1024, max: 65535 });
    for (const ok of [1024, 1025, EFB_DEFAULT_PORT, 65534, 65535]) {
      expect(parseEfbPortSetting(ok)).toBe(ok);
      expect(parseEfbPortSetting(String(ok))).toBe(ok);
    }
    expect(parseEfbPortSetting('  50123 ')).toBe(50123);
    expect(parseEfbPortSetting('01024')).toBe(1024);
  });

  it('anything else is null: out of range, fractions, signs, other notations, other types', () => {
    for (const bad of [1023, 65536, 0, -1, 80, 1024.5, Number.NaN, Number.POSITIVE_INFINITY, '1023', '65536', '-1024', '+1024', '1e4', '0x400', '1_024', '10 24', '', ' ', '123456', null, undefined, true, {}, [1024]]) {
      expect(parseEfbPortSetting(bad), String(bad)).toBeNull();
    }
  });

  it('efbPortOrDefault: the default for anything invalid', () => {
    expect(efbPortOrDefault(50123)).toBe(50123);
    expect(efbPortOrDefault(undefined)).toBe(EFB_DEFAULT_PORT);
    expect(efbPortOrDefault(1023)).toBe(EFB_DEFAULT_PORT);
    expect(efbPortOrDefault('abc')).toBe(EFB_DEFAULT_PORT);
  });
});
