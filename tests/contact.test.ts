import { describe, expect, it } from 'vitest';
import { CONTACT_EMAIL, feedbackIssueUrl, feedbackMailto, licenseMailto, MAX_FEEDBACK } from '../src/shared/contact';

const params = (url: string) => new URLSearchParams(url.slice(url.indexOf('?') + 1));

describe('feedback links', () => {
  it('pre-fills an e-mail to the contact address, encoded, without app info when unticked', () => {
    const url = feedbackMailto('bug', 'Bar & send button: nothing happens?\nSecond line', false);
    expect(url.startsWith(`mailto:${CONTACT_EMAIL}?`)).toBe(true);
    const q = params(url);
    expect(q.get('subject')).toBe('limenn feedback: Something doesn’t work');
    expect(q.get('body')).toBe('Bar & send button: nothing happens?\nSecond line');
  });

  it('caps the message so mail apps don’t cut the link', () => {
    const q = params(feedbackMailto('other', 'x'.repeat(MAX_FEEDBACK + 500), false));
    expect(q.get('body')!.length).toBe(MAX_FEEDBACK);
  });

  it('opens a GitHub issue with a title from the first line and a matching label', () => {
    const url = feedbackIssueUrl('missed', 'AHV number not replaced\ndetails', false);
    expect(url.startsWith('https://github.com/jatlantic/Limenn/issues/new?')).toBe(true);
    const q = new URL(url).searchParams;
    expect(q.get('title')).toBe('Personal data was missed or wrongly replaced: AHV number not replaced');
    expect(q.get('labels')).toBe('bug');
    expect(new URL(feedbackIssueUrl('other', 'hi', false)).searchParams.has('labels')).toBe(false);
  });

  it('asks for a commercial license by e-mail', () => {
    expect(params(licenseMailto()).get('subject')).toBe('limenn commercial license');
  });
});
