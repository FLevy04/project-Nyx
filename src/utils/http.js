'use strict';

const crypto = require('node:crypto');

class HttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    function fail(err) {
      if (settled) return;
      settled = true;
      reject(err);
    }

    function onData(chunk) {
      size += chunk.length;
      if (size > maxBytes) {
        req.removeListener('data', onData);
        req.removeListener('end', onEnd);
        req.resume();
        fail(new HttpError(413, 'payload_too_large', 'Request body too large'));
        return;
      }
      chunks.push(chunk);
    }

    function onEnd() {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        reject(new HttpError(400, 'invalid_json', 'Empty request body'));
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new HttpError(400, 'invalid_body', 'Expected a JSON object'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'invalid_json', 'Malformed JSON body'));
      }
    }

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', (err) => fail(new HttpError(400, 'request_error', err.message)));
    req.on('aborted', () => fail(new HttpError(400, 'request_aborted', 'Request aborted')));
  });
}

function tokenMatches(provided, expected) {
  if (!expected) return true;
  if (typeof provided !== 'string') return false;
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = { HttpError, sendJson, readJsonBody, tokenMatches };
