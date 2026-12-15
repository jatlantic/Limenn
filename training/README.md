# Training data from misses

Every detection miss becomes a labelled example here, so the models can be fine-tuned on it, and the fix covers the
**class** of the miss, not the single string. A new one-off rule for one failing string is not a fix.

## When something is missed

1. **Name the cause**, one of:
   | Cause | Meaning | Usual fix |
   |---|---|---|
   | `rule-too-narrow` | A pattern exists for the kind but not this shape | Generalise the pattern (shape, validator), with examples from several jurisdictions |
   | `model-missed` | Neither rule nor model found a name/organisation/place | Training example; a rule only for structured data (numbers, codes, legal forms) |
   | `model-false-positive` | A model replaced something that is not personal data (courts, statutes, products) | Training example with a `keep` span; a class rule (e.g. "any court + place") until the model learns it |
   | `wrong-type` | Found, but as the wrong kind (an ID as a card number) | Type by structure and checksum, most specific first |
   | `extraction-missed` | The text never reached detection (PDF form fields, comments, headers) | Read that part of the file; the example still goes here so the models see that text too |
2. **Name the class** ("case numbers without a label", "public bodies tagged as ORG"), and test the fix on several
   members of it, not only the one that failed (`web/tests/legal-refs.test.ts` shows how).
3. **Add the example** to `misses.jsonl` in the same change.

## Files

| File | What |
|---|---|
| `misses.jsonl` | Hand-labelled misses, one JSON object per line: `text`, `spans` (personal data, with label), `keep` (text that must stay, label `O`, with why), `cause`, `class`, `fixed_by`, `source`, `added`. |
| `personas.jsonl` | Written by `release-tests/personas/run.mjs`: every persona scenario as a labelled example. Spans the engine didn't type are labelled `REVIEW` and need a label before training. |

Offsets are characters in `text` (UTF-16, as in JavaScript). Labels are the app's types (`PERSON`, `ORG`, `CASE_REF`,
`NATIONAL_ID` … see `src/pii/types.ts`) and `O` for text that must stay readable.

## Using it to fine-tune

- **GLiNER (second detector):** each line becomes `{"tokenized_text": [...], "ner": [[startToken, endToken, label]]}`;
  `keep` spans are left out of `ner`, which teaches the model they are not entities.
- **Token NER (DistilBERT):** BIO tags from `spans`; `keep` spans are tagged `O`.
- Keep a held-out part (e.g. every fifth line) for the benchmark, so a fine-tuned model is measured on misses it hasn't seen.

All data here is invented. Never add real client data.
