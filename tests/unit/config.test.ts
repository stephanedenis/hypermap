import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KEY_DEFS, isAllowedKey, validateKeyValue, readEnvFileKeys, updateEnvFile } from '../../server/config-proxy.mjs';

describe('Configuration des clés API', () => {
  it('écrit, remplace et efface une clé dans .env en préservant le reste', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hypermap-config-'));
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, '# commentaire\nAUTRE_CLE=abc\nFIRMS_MAP_KEY=ancienne\n');
    updateEnvFile(file, 'REALTYAPI_KEY', 'secret-123');
    let text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('# commentaire');
    expect(text).toContain('AUTRE_CLE=abc');
    expect(text).toContain('REALTYAPI_KEY=secret-123');
    updateEnvFile(file, 'FIRMS_MAP_KEY', 'nouvelle');
    text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('FIRMS_MAP_KEY=nouvelle');
    expect(text).not.toContain('ancienne');
    expect(readEnvFileKeys(file).has('REALTYAPI_KEY')).toBe(true);
    updateEnvFile(file, 'REALTYAPI_KEY', '');
    text = fs.readFileSync(file, 'utf8');
    expect(text).not.toContain('REALTYAPI_KEY');
    expect(text).toContain('AUTRE_CLE=abc');
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('refuse les clés non prises en charge et les valeurs invalides', () => {
    expect(KEY_DEFS.map((k) => k.id)).toEqual(['REALTYAPI_KEY', 'FIRMS_MAP_KEY']);
    expect(isAllowedKey('REALTYAPI_KEY')).toBe(true);
    expect(isAllowedKey('PATH')).toBe(false);
    expect(() => validateKeyValue('a\nb')).toThrow();
    expect(() => validateKeyValue('x'.repeat(500))).toThrow();
    expect(validateKeyValue('  abc  ')).toBe('abc');
  });

  it('ne renvoie que les noms de clés présentes (jamais les valeurs)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hypermap-config-'));
    const file = path.join(dir, '.env');
    fs.writeFileSync(file, 'REALTYAPI_KEY=valeur-secrete\n#FIRMS_MAP_KEY=ignore\n');
    const keys = readEnvFileKeys(file);
    expect([...keys]).toEqual(['REALTYAPI_KEY']);
    expect(JSON.stringify([...keys])).not.toContain('valeur-secrete');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
