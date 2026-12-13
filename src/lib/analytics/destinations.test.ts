import {
  getServerAnalyticsDestination,
  getAuditBrowserMeasurementId,
  getBrowserMeasurementId,
  getProductionBrowserId,
  getProductionAnalyticsStart,
} from './destinations';

describe('GA4 production release boundary', () => {
  const saved = process.env;
  const origin = 'https://mythoria.pt';
  const id = 'G-86D0QFW197';
  beforeEach(() => {
    process.env = {
      ...saved,
      ANALYTICS_DELIVERY_TARGET: 'production',
      ANALYTICS_PRIVACY_PAUSE: 'false',
      NEXT_PUBLIC_BASE_URL: origin,
      NEXT_PUBLIC_GA_MEASUREMENT_ID: id,
      GOOGLE_ANALYTICS_API_SECRET: 'fixture',
      ANALYTICS_PRODUCTION_START_AT: '2026-01-01T00:00:00Z',
    };
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-13T00:00:00Z'));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.env = saved;
    delete document.body.dataset.ga4Stream;
  });
  it.each([
    '',
    '2026-02-30T00:00:00Z',
    '2026-01-01',
    '2026-01-01T24:00:00Z',
    '2026-01-01T10:00:00+01:00',
    '2027-01-01T00:00:00Z',
  ])('fails closed at cutoff %s', (value) => {
    process.env.ANALYTICS_PRODUCTION_START_AT = value;
    expect(getProductionAnalyticsStart()).toBeUndefined();
    expect(getServerAnalyticsDestination()).toBeUndefined();
    expect(getProductionBrowserId()).toBeUndefined();
  });
  it('requires an enabled runtime, exact origin, stream and kill switch and never grants Ads', () => {
    expect(getBrowserMeasurementId(origin)).toBeUndefined();
    expect(getProductionBrowserId()).toBe(id);
    document.body.dataset.ga4Stream = id;
    expect(getBrowserMeasurementId(origin)).toBe(id);
    expect(getBrowserMeasurementId('https://other.invalid')).toBeUndefined();
    expect(getAuditBrowserMeasurementId(origin)).toBeUndefined();
    process.env.ANALYTICS_PRIVACY_PAUSE = 'true';
    expect(getBrowserMeasurementId(origin)).toBeUndefined();
    expect(getServerAnalyticsDestination()).toBeUndefined();
  });
  it('leaves audit isolated and independent of the production cutoff', () => {
    Object.assign(process.env, {
      ANALYTICS_DELIVERY_TARGET: 'audit',
      NEXT_PUBLIC_BASE_URL: 'http://localhost:3123',
      NEXT_PUBLIC_ANALYTICS_AUDIT_MEASUREMENT_ID: 'G-AUDIT',
      NEXT_PUBLIC_ANALYTICS_AUDIT_ORIGIN: 'http://localhost:3123',
      ANALYTICS_AUDIT_API_SECRET: 'audit-fixture',
      ANALYTICS_PRODUCTION_START_AT: '',
    });
    expect(getServerAnalyticsDestination()?.measurementId).toBe('G-AUDIT');
    expect(getProductionBrowserId()).toBeUndefined();
  });
});
