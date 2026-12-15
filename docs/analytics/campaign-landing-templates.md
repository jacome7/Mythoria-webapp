# Campaign landing URLs

Use `https://mythoria.pt/{locale}/campaign/{landing}` for paid links. Replace `{locale}` with an explicit supported locale such as `pt-PT` or `es-ES`. The app uses the localized homepage content and selects the theme from the landing path. Anonymous traffic is grouped by the fixed landing key across locales.

| Platform    | Landing              | Final URL suffix                                                                                   |
| ----------- | -------------------- | -------------------------------------------------------------------------------------------------- |
| Google Ads  | `personalized-books` | `utm_source=google&utm_medium=cpc&utm_campaign=SEA_PT_LivrosPersonalizados_Search_NonBrand_202607` |
| Google Ads  | `grandparents`       | `utm_source=google&utm_medium=cpc&utm_campaign=SEA_PT_AvosNetos_Search_Diaspora_202607`            |
| Google Ads  | `romance`            | `utm_source=google&utm_medium=cpc&utm_campaign=SEA_PT_Romance_Search_AlwaysOn_202607`              |
| Google Ads  | `family-travel`      | `utm_source=google&utm_medium=cpc&utm_campaign=SEA_PT_LivrosViagens_Search_202608`                 |
| Google Ads  | `supportive-stories` | `utm_source=google&utm_medium=cpc&utm_campaign=SEA_PT_HistoriasApoio_Search_AlwaysOn_202607`       |
| Google Ads  | `brand-search`       | `utm_source=google&utm_medium=cpc&utm_campaign=brand_search`                                       |
| ChatGPT Ads | `personalized-books` | `utm_source=chatgpt&utm_medium=cpc&utm_campaign=personalized_books`                                |
| ChatGPT Ads | `kids-adventures`    | `utm_source=chatgpt&utm_medium=cpc&utm_campaign=kids_adventures`                                   |
| ChatGPT Ads | `romance`            | `utm_source=chatgpt&utm_medium=cpc&utm_campaign=romance`                                           |
| ChatGPT Ads | `sports-teams`       | `utm_source=chatgpt&utm_medium=cpc&utm_campaign=sports_teams`                                      |
| ChatGPT Ads | `grandparents`       | `utm_source=chatgpt&utm_medium=cpc&utm_campaign=grandparents`                                      |

For ChatGPT Ads, place these values in the creative destination URL when a template is shared across different creative intents. Verify any campaign or creative override and remove conflicting campaign parameters. Use the fixed labels and omit raw campaign and ad macros. For Google Ads, retain auto-tagging and use the final URL suffix field without a leading question mark, after verifying account, campaign, group, and ad overrides.

Before activation, test canonical host, locale and legacy redirects, and verify recognised fields reach a clean first GA4 page view with an existing analytics grant. Confirm session classification with the audit property. A later grant starts measurement at the time of the choice. Request counts reflect each eligible document request, including arrivals without advertising consent. They cannot establish an individual customer’s acquisition source.

An anonymous request has no browser identifier. A consented registration can carry a single-use reference through Clerk from a direct CTA or a [prepared sign-in entry](marketing.md#authentication-and-shared-reading). The matching browser binding is HttpOnly, and the signup event uses the client, session, permissions and approved campaign frozen before account creation. The handoff expires after 30 minutes. Consumed evidence is retained for 30 days for reconciliation and is removed when the receipt is revoked. Without valid original evidence, signup still completes and reporting records missing handoff coverage.
