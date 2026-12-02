import { getStore } from '@netlify/blobs';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const MAX_BODY_BYTES = 2_500_000;
const STORE_NAME = 'athle-clubs';
const CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{3,23}$/;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  }
});

function normalizeClubCode(value) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

function validateCredentials(clubCode, accessCode) {
  if (!CODE_PATTERN.test(clubCode)) return 'Le code club doit contenir 4 à 24 caractères : lettres, chiffres ou tirets.';
  if (String(accessCode || '').length < 6 || String(accessCode || '').length > 64) return 'Le code d’accès doit contenir 6 à 64 caractères.';
  return null;
}

function hashAccessCode(accessCode, salt) {
  return scryptSync(String(accessCode), salt, 32).toString('hex');
}

function validAccessCode(accessCode, record) {
  if (!record?.salt || !record?.accessHash) return false;
  const actual = Buffer.from(hashAccessCode(accessCode, record.salt), 'hex');
  const expected = Buffer.from(record.accessHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function cleanData(data) {
  const safe = data && typeof data === 'object' ? data : {};
  return {
    version: 2,
    athletes: Array.isArray(safe.athletes) ? safe.athletes.slice(0, 5000) : [],
    competitions: Array.isArray(safe.competitions) ? safe.competitions.slice(0, 1000) : [],
    customEvents: Array.isArray(safe.customEvents) ? safe.customEvents.slice(0, 500) : [],
    clubName: String(safe.clubName || '').slice(0, 120)
  };
}

function publicRecord(record) {
  return {
    clubCode: record.clubCode,
    clubName: record.clubName,
    revision: record.revision,
    updatedAt: record.updatedAt,
    updatedBy: record.updatedBy,
    data: record.data
  };
}

export default async (request) => {
  if (request.method === 'GET') return json({ available: true, service: 'Athlé Compétition Sync' });
  if (request.method !== 'POST') return json({ error: 'Méthode non autorisée.' }, 405);

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) return json({ error: 'Le fichier de données dépasse 2,5 Mo.' }, 413);

  let body;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return json({ error: 'Le fichier de données dépasse 2,5 Mo.' }, 413);
    body = JSON.parse(raw);
  } catch {
    return json({ error: 'Requête JSON invalide.' }, 400);
  }

  const action = String(body.action || '');
  const clubCode = normalizeClubCode(body.clubCode);
  const accessCode = String(body.accessCode || '');
  const credentialError = validateCredentials(clubCode, accessCode);
  if (credentialError) return json({ error: credentialError }, 400);

  const key = `clubs/${clubCode}`;
  const store = getStore({ name: STORE_NAME, consistency: 'strong' });

  try {
    if (action === 'create') {
      const clubName = String(body.clubName || '').trim().slice(0, 120);
      if (!clubName) return json({ error: 'Le nom du club est obligatoire.' }, 400);
      const salt = randomBytes(16).toString('hex');
      const now = new Date().toISOString();
      const record = {
        version: 1,
        clubCode,
        clubName,
        salt,
        accessHash: hashAccessCode(accessCode, salt),
        revision: 1,
        updatedAt: now,
        updatedBy: String(body.coachName || 'Coach').trim().slice(0, 80) || 'Coach',
        data: cleanData({ ...body.data, clubName })
      };
      const result = await store.setJSON(key, record, { onlyIfNew: true, metadata: { clubName, updatedAt: now } });
      if (!result.modified) return json({ error: 'Ce code club est déjà utilisé.', code: 'CLUB_EXISTS' }, 409);
      return json(publicRecord(record), 201);
    }

    const entry = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
    if (!entry) return json({ error: 'Club introuvable. Vérifiez le code club.', code: 'NOT_FOUND' }, 404);
    const record = entry.data;
    if (!validAccessCode(accessCode, record)) return json({ error: 'Code d’accès incorrect.', code: 'UNAUTHORIZED' }, 401);

    if (action === 'load') return json(publicRecord(record));

    if (action === 'save') {
      const requestedRevision = Number(body.revision || 0);
      if (!body.force && requestedRevision !== Number(record.revision || 0)) {
        return json({
          error: 'Les données ont été modifiées depuis un autre appareil.',
          code: 'REVISION_CONFLICT',
          remote: publicRecord(record)
        }, 409);
      }
      const now = new Date().toISOString();
      const nextRecord = {
        ...record,
        clubName: String(body.clubName || record.clubName).trim().slice(0, 120) || record.clubName,
        revision: Number(record.revision || 0) + 1,
        updatedAt: now,
        updatedBy: String(body.coachName || 'Coach').trim().slice(0, 80) || 'Coach',
        data: cleanData(body.data)
      };
      nextRecord.data.clubName = nextRecord.clubName;
      const result = await store.setJSON(key, nextRecord, {
        onlyIfMatch: entry.etag,
        metadata: { clubName: nextRecord.clubName, updatedAt: now }
      });
      if (!result.modified) return json({ error: 'Une autre modification vient d’être enregistrée. Rechargez les données.', code: 'REVISION_CONFLICT' }, 409);
      return json(publicRecord(nextRecord));
    }

    return json({ error: 'Action inconnue.' }, 400);
  } catch (error) {
    console.error('sync_error', error);
    return json({ error: 'Le service de synchronisation est temporairement indisponible.' }, 503);
  }
};

export const config = { path: '/api/sync' };
