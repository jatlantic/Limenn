# Legal basis of the GDPR / POPIA / FADP columns

Settings → "What limenn replaces" shows how each law treats each type. The table is `LAW_BASIS` in
`src/shared/policy.ts`; this file says where it comes from. Change both together, with the article.
Checked on 14 December 2026. It is a guide made by reading the texts, not legal advice; a lawyer has not reviewed it.

## Sources (official texts)

| Law | Text |
|---|---|
| GDPR | Regulation (EU) 2016/679, Publications Office of the EU, CELEX 32016R0679 |
| POPIA | Protection of Personal Information Act 4 of 2013, Government Gazette 37067 (gov.za) |
| FADP | Federal Act on Data Protection, SR 235.1, Fedlex, English, version of 7 July 2025 (the English text has no legal force; German, French and Italian do) |
| EU Court of Justice | C-582/14 *Breyer* (IP addresses); C-184/20 (data that reveals a special category indirectly) |

## What the texts say

- **All three define personal data openly, not as a list.** GDPR Art. 4(1): "any information relating to an identified or
  identifiable natural person". FADP Art. 5(a): the same words. POPIA s. 1: "information relating to an identifiable, living,
  natural person … including, but not limited to" a list. So a birth date, a job or a marital status is personal data under
  all three, also where the law doesn't name it. Being named is no condition.
- **A value counts when it relates to a person.** A postal code, a city or an amount alone often doesn't; with other
  details it does (GDPR Recital 26: "directly or indirectly", "all the means reasonably likely to be used").
- **Companies:** only POPIA ("where it is applicable, an identifiable, existing juristic person"). GDPR Recital 14 and FADP
  Art. 2(1) leave them out. A firm named after its owner can still identify a person.
- **Stricter rules:** GDPR Art. 9(1) and 10, POPIA s. 26, FADP Art. 5(c). Of the types limenn finds, that is health data, and
  case references where the case is criminal (FADP: also administrative). Civil cases are not in any of the three lists.
- **Account numbers:** POPIA s. 105 and 106 make serious misuse an offence; the other two have no such rule.
- **Indirect hints count too:** by C-184/20, data that only lets someone infer a special category falls under GDPR Art. 9
  (there: a partner's name revealing sexual orientation). limenn can't judge such hints.

## What the table doesn't say

- These laws don't simply forbid sending personal data to an AI service. They ask for a legal basis, information, contracts,
  security and more. Replacing data lowers the risk; it doesn't settle those duties.
- Text with placeholders is *pseudonymised*, not anonymous, for whoever holds the mapping (GDPR Recital 26), so for the
  user it is still personal data.
- Detection misses some values. A ✓ says how the law treats the type, not that every value is found.

## Not found yet

`GAPS` in `policy.ts`. Genetic data under POPIA: s. 1 counts "DNA analysis" and "blood typing" as biometrics. Sex life under
FADP: part of the "private sphere" in Art. 5(c)(2) (German: "Intimsphäre").
