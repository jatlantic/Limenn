import { describe, expect, it } from 'vitest';
import { detectRegex } from '../src/pii/regex';
import { detectVehiclePlates } from '../src/pii/vehicle';
import { jurisdictionGaps, jurisdictionTypes, typeExample } from '../src/shared/policy';

const plates = (t: string) => detectVehiclePlates(t).map((e) => e.text);

describe('vehicle number plates', () => {
  it.each([
    ['Der Wagen mit ZH 123456 stand vor dem Haus.', 'ZH 123456'],
    ['Kennzeichen BE 1234, Halter unbekannt', 'BE 1234'],
    ['Halter von M-AB 1234 ist Herr Kurz.', 'M-AB 1234'],
    ['Fahrzeug W-12345 X wurde abgeschleppt', 'W-12345 X'],
    ['La voiture AB-123-CD est garée.', 'AB-123-CD'],
    ['kenteken 12-ABC-3 bij de garage', '12-ABC-3'],
    ['auto targata EX 123 YZ', 'EX 123 YZ'],
    ['coche 1234 BCD en Madrid', '1234 BCD'],
    ['car LV71 XYZ was seen', 'LV71 XYZ'],
    ['Vehicle BC 12 DE GP parked outside', 'BC 12 DE GP'],
    ['the bakkie CA 123-456 belongs to him', 'CA 123-456'],
    ['ND 123-456 at the gate', 'ND 123-456'],
    ['license plate K4R-278', 'K4R-278'],
    ['Kennzeichen ZH 123456 Peter fuhr', 'ZH 123456'],
  ])('%s', (text, v) => expect(plates(text)).toContain(v));

  it.each([
    'BE 2025 und GE 1205',
    'A-1010 Wien, CH-8001 Zürich',
    'EU-US 2024 agreement',
    'CHF 100 000 und 1000 CHF',
    'HD 500 GB',
    'Kennzeichen ist unbekannt',
    'am 12-03-24 und ISO-IEC 27001',
    '2024 BMW models',
  ])('no plate in "%s"', (text) => expect(plates(text)).toEqual([]));

  it('wins over the generic ID rules for the same span', () => {
    const hits = detectRegex('Kennzeichen ZH 123456').filter((e) => e.text === 'ZH 123456');
    expect(hits[0].type).toBe('VEHICLE_PLATE');
  });

  it('is named by every law preset, no longer a gap', () => {
    for (const j of ['fadp', 'gdpr', 'popia'] as const) {
      expect(jurisdictionTypes(j)).toContain('VEHICLE_PLATE');
      expect(jurisdictionGaps(j)).not.toContain('Vehicle number plates');
    }
  });
});

describe('examples follow the chosen law', () => {
  it('Swiss by default and for FADP, German for GDPR, South African for POPIA', () => {
    expect(typeExample('PHONE')).toBe('+41 44 123 45 67');
    expect(typeExample('PHONE', 'fadp')).toBe('+41 44 123 45 67');
    expect(typeExample('PHONE', 'gdpr')).toMatch(/^\+49/);
    expect(typeExample('PHONE', 'popia')).toMatch(/^\+27/);
    expect(typeExample('VEHICLE_PLATE', 'popia')).toBe('CA 123-456');
    expect(typeExample('HEALTH', 'popia')).toBe('diabetes type 2'); // words stay English
  });
  it('each example is found by the detector it illustrates', () => {
    for (const [type, j] of [['VEHICLE_PLATE', 'gdpr'], ['VEHICLE_PLATE', 'popia'], ['IBAN', 'gdpr'], ['PHONE', 'gdpr'], ['PHONE', 'popia'], ['EMAIL', 'popia']] as const) {
      const ex = typeExample(type, j);
      expect(detectRegex(`x ${ex} y`).some((e) => e.type === type && e.text === ex), `${type} ${j}: ${ex}`).toBe(true);
    }
  });
});
