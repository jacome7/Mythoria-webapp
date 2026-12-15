/** @jest-environment node */
import { NextRequest } from 'next/server';
import { GET } from './route';

const origin = 'http://localhost:43129';
const frame = 'http://localhost:43130';
function request(path = '', site = 'same-site', dest = 'iframe') {
  return new NextRequest(frame + '/api/analytics/frame' + path, {
    headers: {
      'sec-fetch-dest': dest,
      'sec-fetch-site': site,
      referer: origin + '/en-US/s/private-token',
    },
  });
}
describe('isolated GA document', () => {
  const saved = process.env;
  beforeEach(() => {
    process.env = {
      ...saved,
      NEXT_PUBLIC_ANALYTICS_AUDIT_ORIGIN: origin,
      ANALYTICS_AUDIT_FRAME_ORIGIN: frame,
      NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID: 'G-TEST123',
      ANALYTICS_PRIVACY_PAUSE: 'false',
    };
  });
  afterEach(() => {
    process.env = saved;
  });
  it('pins production to the www frame and canonical parent, never exposing the server credential', async () => {
    Object.assign(process.env, {
      ANALYTICS_DELIVERY_TARGET: 'production',
      NEXT_PUBLIC_BASE_URL: 'https://mythoria.pt',
      NEXT_PUBLIC_GA_MEASUREMENT_ID: 'G-86D0QFW197',
      GOOGLE_ANALYTICS_API_SECRET: 'private-fixture-secret',
      ANALYTICS_PRODUCTION_START_AT: '2026-01-01T00:00:00.000Z',
    });
    const visit = (host: string) =>
      GET(
        new NextRequest('https://' + host + '/api/analytics/frame', {
          headers: { host, 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-site' },
        }),
      );
    expect(visit('mythoria.pt').status).toBe(404);
    expect(visit('www.mythoria.pt.external.invalid').status).toBe(404);
    const response = visit('www.mythoria.pt');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain(
      'frame-ancestors https://mythoria.pt;',
    );
    const body = await response.text();
    expect(body).toContain('G-86D0QFW197');
    expect(body).not.toContain('private-fixture-secret');
    process.env.ANALYTICS_DELIVERY_TARGET = 'off';
    expect(visit('www.mythoria.pt').status).toBe(404);
  });
  it('refuses direct navigation, private queries, wrong origins, production IDs and paused traffic', () => {
    expect(GET(request('', 'same-site', 'document')).status).toBe(404);
    expect(GET(request('?private-token')).status).toBe(404);
    expect(GET(request('', 'cross-site')).status).toBe(404);
    expect(GET(request('', 'same-origin')).status).toBe(404);
    process.env.ANALYTICS_AUDIT_FRAME_ORIGIN = origin;
    expect(GET(request()).status).toBe(404);
    process.env.ANALYTICS_AUDIT_FRAME_ORIGIN = frame;
    process.env.ANALYTICS_PRIVACY_PAUSE = 'true';
    expect(GET(request()).status).toBe(404);
    process.env.ANALYTICS_PRIVACY_PAUSE = 'false';
    process.env.NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID = 'G-86D0QFW197';
    expect(GET(request()).status).toBe(404);
  });
  it('returns only an isolated no-store document without application context', async () => {
    const response = GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    const policy = response.headers.get('content-security-policy');
    expect(policy).toContain('sandbox allow-scripts allow-same-origin;');
    expect(policy).toContain('frame-ancestors ' + origin + ';');
    const body = await response.text();
    expect(body).toContain('<meta name="referrer" content="no-referrer">');
    expect(body).toContain("script.referrerPolicy = 'no-referrer'");
    expect(body).toContain('G-TEST123');
    expect(body).toContain("e.origin !== '" + origin + "'");
    expect(body).toContain("location.origin !== '" + frame + "'");
    expect(body).not.toContain('private-token');
    expect(body).toContain('send_page_view:false');
    expect(body).toContain("ad_storage:'denied'");
  });
});
