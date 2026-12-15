import request from './request';
import { SUPPORTED_LOCALES } from '@/config/locales';

jest.mock('next-intl/server', () => ({ getRequestConfig: (load: unknown) => load }));
jest.mock('./routing', () => ({
  routing: { locales: ['en-US', 'pt-PT', 'es-ES', 'fr-FR', 'de-DE'], defaultLocale: 'en-US' },
}));

it.each(SUPPORTED_LOCALES)(
  'keeps voucher redemption and closure messages available in %s',
  async (locale) => {
    const { messages } = await request({ requestLocale: Promise.resolve(locale) });
    expect(messages).toMatchObject({
      Voucher: {
        haveCode: expect.any(String),
        placeholder: expect.any(String),
        apply: expect.any(String),
        checking: expect.any(String),
        invalid: expect.any(String),
        unavailable: expect.any(String),
        sectionHeading: expect.any(String),
        sectionSubheading: expect.any(String),
      },
      DirectPayments: { promoApplied: expect.stringContaining('{amount}') },
      DeleteAccount: { confirmation: { forfeit: expect.stringContaining('{amount}') } },
    });
  },
);
