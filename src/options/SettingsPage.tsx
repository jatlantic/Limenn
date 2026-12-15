// Settings page (proof of concept on Astryx). Same behaviour as the old vanilla page: the protected list saves
// immediately, the other settings on "save settings". Everything stays on this computer.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { HStack, Layout, LayoutContent, StackItem, VStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { List, ListItem } from '@astryxdesign/core/List';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';

import { customEntities, ENTITY_TYPES, guessType, looksLikeShape, makeRule, normalizeValue, parseRules, type ProtectedRule, sameRule, validateShape } from '../pii/custom';
import { mergeEntities } from '../pii/merge';
import { detectRegex } from '../pii/regex';
import type { EntityType, Settings } from '../pii/types';
import { buildInfo, FEEDBACK_KINDS, type FeedbackKind, feedbackIssueUrl, feedbackMailto, licenseMailto, OPEN_SECTION_KEY } from '../shared/contact';
import { PROTECTED_KEY } from '../shared/jobs';
import { IS_FIREFOX, IS_MAC_APP } from '../shared/platform';
import { addProtected, loadProtected, loadSettings, removeProtected, saveProtected, saveSettings } from '../shared/storage';
import { macAccount, type MacOrgMembers } from '../host/mac';
import {
  ACCOUNT_KEY,
  ALL_TYPES,
  type AccountSummary,
  effectiveDisabled,
  JURISDICTIONS,
  type JurisdictionId,
  jurisdictionGaps,
  jurisdictionTypes,
  type OrgPolicy,
  parseAccount,
  parsePolicy,
  POLICY_KEY,
  LAW_SHORT,
  lawsFor,
  TYPE_GROUPS,
  TYPE_INFO,
  typeExample,
} from '../shared/policy';

const INFO = Object.fromEntries(TYPE_INFO.map((t) => [t.type, t])) as Record<EntityType, (typeof TYPE_INFO)[number]>;

const NEXT_GEN = [
  { value: 'vault', label: 'For prompts and vault documents (recommended)' },
  { value: 'all', label: 'Everywhere, also every attached document (slower)' },
  { value: 'off', label: 'Off' },
];
const MONEY = [
  { value: 'none', label: 'Keep all amounts, so the AI can calculate with them' },
  { value: 'context', label: 'Redact personal amounts only (salary, rent, deposit, debt…)' },
  { value: 'all', label: 'Redact every amount' },
];
const WARN_TYPES = new Set<EntityType>(['PERSON', 'ADDRESS', 'EMAIL', 'PHONE', 'IBAN', 'CREDIT_CARD', 'NATIONAL_ID', 'ID_NUMBER', 'CASE_REF', 'HEALTH']);
const REPO = 'https://github.com/jatlantic/Limenn';

/** Section frame from the settings template: title and help on the left, controls on the right. */
function SettingsSection({ id, title, help, children }: { id?: string; title: string; help: string; children: ReactNode }) {
  return (
    <section id={id}>
      <Grid columns={{ minWidth: 280, max: 2 }} gap={8}>
        <VStack gap={1}>
          <Heading level={3} accessibilityLevel={2}>{title}</Heading>
          <Text type="supporting" color="secondary">{help}</Text>
        </VStack>
        <VStack gap={4}>{children}</VStack>
      </Grid>
    </section>
  );
}

function useProtected() {
  const [rules, setRules] = useState<ProtectedRule[]>([]);
  useEffect(() => {
    const load = () => void loadProtected().then(setRules);
    load();
    const onChange = (c: Record<string, chrome.storage.StorageChange>) => c[PROTECTED_KEY] && load();
    chrome.storage.local.onChanged.addListener(onChange);
    return () => chrome.storage.local.onChanged.removeListener(onChange);
  }, []);
  return rules;
}

function ProtectedSection() {
  const rules = useProtected();
  const [raw, setRaw] = useState('');
  const [type, setType] = useState<EntityType>(ENTITY_TYPES[0]);
  const [typeTouched, setTypeTouched] = useState(false);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [tryText, setTryText] = useState('');
  const file = useRef<HTMLInputElement>(null);

  const value = normalizeValue(raw);
  const kind: ProtectedRule['kind'] = looksLikeShape(value) ? 'shape' : 'words';
  const error = !value ? undefined : kind === 'shape' ? validateShape(value) : value.length < 2 ? 'Enter at least 2 characters.' : undefined;
  const shownType = !typeTouched && value ? guessType(value) : type;
  const hint = !value ? undefined : kind === 'shape' ? 'pattern · # digit, A letter, * any characters inside a word' : 'word or phrase · any case, whole words only';

  const add = async () => {
    if (!value || error) return;
    await addProtected(makeRule(kind, value, shownType));
    setRaw('');
    setTypeTouched(false);
    setNote(null);
  };

  const exportList = () => {
    const blob = new Blob([JSON.stringify({ limenn: 'protected-list', version: 1, rules }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `limenn-protected-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const importList = async (f: File | undefined) => {
    if (!f) return;
    let incoming: ProtectedRule[] = [];
    try {
      incoming = parseRules(JSON.parse(await f.text()));
    } catch {
      incoming = [];
    }
    if (!incoming.length) return setNote({ text: 'That file has no protected words or patterns limenn can read.', bad: true });
    const current = await loadProtected();
    const added = incoming.filter((r) => !current.some((x) => sameRule(x, r)));
    await saveProtected([...current, ...added]);
    const dup = incoming.length - added.length;
    setNote({ text: `Imported ${added.length} new entr${added.length === 1 ? 'y' : 'ies'}${dup ? ` (${dup} already in your list)` : ''}.`, bad: false });
  };

  // Preview: one pass over the text with the user's rules only.
  const preview = useMemo(() => {
    if (!tryText) return null;
    const ents = mergeEntities(customEntities(tryText, rules));
    const parts: ReactNode[] = [];
    let pos = 0;
    for (const e of ents) {
      parts.push(tryText.slice(pos, e.start), <mark key={e.start} title={e.type}>{e.text}</mark>);
      pos = e.end;
    }
    parts.push(tryText.slice(pos));
    return { parts, count: ents.length };
  }, [tryText, rules]);

  return (
    <SettingsSection
      id="protected"
      title="Protected words & patterns"
      help="Always replaced, in every message and file. Add a word or phrase (Projekt Falke) or a pattern: # one digit, A one letter, * any characters inside a word, such as EMP-##### or *@acme.ch. You can also click any word in the workspace."
    >
      <HStack gap={2} vAlign="end" wrap="wrap">
        <StackItem size="fill">
          <TextInput
            label="Word, phrase or pattern"
            value={raw}
            onChange={setRaw}
            placeholder="word, phrase or pattern"
            status={error ? { type: 'error', message: error } : undefined}
            description={error ? undefined : hint}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              void add();
            }}
          />
        </StackItem>
        <Selector
          label="Replace as"
          options={[...ENTITY_TYPES]}
          value={shownType}
          onChange={(v) => {
            if (!v) return;
            setType(v as EntityType);
            setTypeTouched(true);
          }}
        />
        <Button label="add" variant="primary" isDisabled={!value || !!error} onClick={add} />
      </HStack>
      {note && <Banner status={note.bad ? 'error' : 'success'} title={note.text} />}

      <List density="compact">
        {rules.length ? (
          rules.map((r) => (
            <ListItem
              key={r.id}
              startContent={<Badge label={r.kind === 'shape' ? 'pattern' : 'words'} variant={r.kind === 'shape' ? 'orange' : 'neutral'} />}
              label={r.value}
              description={r.type}
              endContent={<Button label="remove" variant="ghost" size="sm" onClick={() => removeProtected(r.id)} />}
            />
          ))
        ) : (
          <ListItem label="Nothing yet. Add a word above, or click one in the workspace." />
        )}
      </List>

      <TextArea label="Try it on a text" description="Paste a text to see what your list protects (it stays on this page)." value={tryText} onChange={setTryText} rows={3} />
      {preview && (
        <Text>
          {preview.parts} <Badge label={`${preview.count} protected`} variant="info" />
        </Text>
      )}

      <HStack gap={2} vAlign="center" wrap="wrap">
        <Button label="export list" variant="secondary" size="sm" onClick={exportList} />
        <Button label="import list" variant="secondary" size="sm" onClick={() => file.current?.click()} />
        <input
          ref={file}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={(e) => {
            void importList(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <Text type="supporting" color="secondary">The file contains your protected terms: keep it private.</Text>
      </HStack>
    </SettingsSection>
  );
}

/** The account summary and the admin's policy (Mac app, signed in), kept current when the native side updates them. */
function useOrg() {
  const [org, setOrg] = useState<{ account: AccountSummary | null; policy: OrgPolicy | null }>({ account: null, policy: null });
  useEffect(() => {
    const load = () =>
      void chrome.storage.local.get([ACCOUNT_KEY, POLICY_KEY]).then((r) => setOrg({ account: parseAccount(r[ACCOUNT_KEY]), policy: parsePolicy(r[POLICY_KEY]) }));
    load();
    const onChange = (c: Record<string, chrome.storage.StorageChange>) => (c[ACCOUNT_KEY] || c[POLICY_KEY]) && load();
    chrome.storage.local.onChanged.addListener(onChange);
    return () => chrome.storage.local.onChanged.removeListener(onChange);
  }, []);
  return org;
}

/** One switch per data type; a jurisdiction marks the types its law names and lists what limenn can't filter yet. */
function TypeSwitches({ disabled, onChange, locked, jurisdiction }: { disabled: EntityType[]; onChange: (d: EntityType[]) => void; locked?: boolean; jurisdiction?: JurisdictionId }) {
  const required = new Set(jurisdiction ? jurisdictionTypes(jurisdiction) : []);
  const off = new Set(disabled);
  const gaps = jurisdiction ? jurisdictionGaps(jurisdiction) : [];
  return (
    <VStack gap={2}>
      <HStack gap={2} wrap="wrap">
        <Button label="all on" variant="ghost" size="sm" isDisabled={locked} onClick={() => onChange([])} />
        <Button label="all off" variant="ghost" size="sm" isDisabled={locked} onClick={() => onChange([...ALL_TYPES])} />
      </HStack>
      <Text type="supporting" color="secondary">Markers show which laws require a type to be protected.</Text>
      {TYPE_GROUPS.map((g) => (
        <VStack key={g.label} gap={2}>
          <Text weight="semibold">{g.label}</Text>
          <Grid columns={{ minWidth: 220, max: 2 }} gap={3}>
            {g.types.map((type) => {
              const t = INFO[type];
              const laws = lawsFor(type);
              return (
                <VStack key={type} gap={1}>
                  <CheckboxInput
                    label={t.label}
                    description={`e.g. ${typeExample(type, jurisdiction)}`}
                    value={!off.has(type)}
                    isDisabled={locked}
                    onChange={(on) => onChange(on ? disabled.filter((x) => x !== type) : [...disabled, type])}
                  />
                  <HStack gap={1} wrap="wrap">
                    {laws.length ? (
                      laws.map((l) => <Badge key={l} label={LAW_SHORT[l]} variant={l === jurisdiction ? 'info' : 'neutral'} />)
                    ) : (
                      <Text type="supporting" color="secondary">not required by these laws</Text>
                    )}
                  </HStack>
                </VStack>
              );
            })}
          </Grid>
        </VStack>
      ))}
      {jurisdiction && [...required].some((t) => off.has(t)) && (
        <Banner status="warning" title="Some types the law names are switched off" description="They reach the assistant unchanged." />
      )}
      {gaps.length > 0 && <Text type="supporting" color="secondary">Not filtered yet: {gaps.join(' · ')}. Add the words you need under “Always protect”.</Text>}
    </VStack>
  );
}

const JURISDICTION_OPTIONS = [{ value: '', label: 'No preset' }, ...JURISDICTIONS.map((j) => ({ value: j.id, label: j.label }))];

function TypesSection() {
  const showToast = useToast();
  const { account, policy } = useOrg();
  const [s, setS] = useState<Settings | null>(null);
  useEffect(() => void loadSettings().then(setS), [policy]);
  if (!s) return null;
  const jur = s.jurisdiction ?? '';
  const setJur = async (jurisdiction: JurisdictionId | '') => {
    setS({ ...s, jurisdiction });
    await saveSettings({ ...(await loadSettings()), jurisdiction });
  };
  const { locked } = effectiveDisabled(s.disabledTypes, policy);
  const save = async (disabledTypes: EntityType[]) => {
    setS({ ...s, disabledTypes });
    await saveSettings({ ...(await loadSettings()), disabledTypes });
    showToast({ body: 'Saved.', uniqueID: 'types-saved' });
  };
  const managedBy = account?.role === 'user' ? (account.admin || 'your admin') : 'you, as admin';
  return (
    <SettingsSection
      title="What limenn replaces"
      help="Each kind of personal data limenn finds. A kind switched off is sent to the assistant unchanged. Your own words under “Always protect” are replaced either way."
    >
      {locked && <Banner status="info" title={`Set by your organisation, ${account?.org ?? ''}`} description={`Managed by ${managedBy}.`} />}
      {!locked && policy?.disabledTypes && <Text type="supporting" color="secondary">Your organisation's standard is the starting point; you can change it.</Text>}
      {!locked && (
        <Selector
          label="Start from a law"
          description="Marks the kinds of data the law names and lists those limenn can't filter yet. Nothing is switched off for you."
          options={JURISDICTION_OPTIONS}
          value={jur}
          onChange={(v) => void setJur((v ?? '') as JurisdictionId | '')}
        />
      )}
      <TypeSwitches disabled={s.disabledTypes} onChange={save} locked={locked} jurisdiction={(locked && policy?.jurisdiction) || jur || policy?.jurisdiction} />
    </SettingsSection>
  );
}

/** Admins (Mac app): the organisation's standard or one member's settings, optionally locked for users. */
function OrgSection() {
  const showToast = useToast();
  const [data, setData] = useState<MacOrgMembers | null>(null);
  const [target, setTarget] = useState<string>('');
  const [draft, setDraft] = useState<OrgPolicy>({});
  const [error, setError] = useState('');
  const load = () =>
    macAccount
      .members()
      .then(setData)
      .catch((e: Error) => setError(e.message));
  useEffect(() => void load(), []);
  useEffect(() => {
    if (!data) return;
    const raw = target ? data.members.find((m) => m.id === target)?.policy : data.standard;
    setDraft(parsePolicy(raw ? JSON.parse(raw) : null) ?? {});
  }, [data, target]);
  if (error) return <Banner status="error" title="Organisation settings are not available" description={error} />;
  if (!data) return null;
  const options = [{ value: '', label: 'Everyone (organisation standard)' }, ...data.members.map((m) => ({ value: m.id, label: `${m.email}${m.role === 'admin' ? ' (admin)' : ''}` }))];
  const save = async () => {
    try {
      await macAccount.setPolicy(target || null, draft);
      await load();
      showToast({ body: 'Saved for your organisation.', uniqueID: 'org-saved' });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <SettingsSection
      title="Organisation settings"
      help="As admin you set what limenn replaces for everyone, or for one person (their row overrides the standard). Locked settings can't be changed by users. Members and plan: Account in the sidebar."
    >
      <Selector label="Settings for" options={options} value={target} onChange={(v) => setTarget(v ?? '')} />
      <Selector
        label="Law"
        options={JURISDICTION_OPTIONS}
        value={draft.jurisdiction ?? ''}
        onChange={(v) => setDraft({ ...draft, jurisdiction: (v || undefined) as JurisdictionId | undefined })}
      />
      <TypeSwitches disabled={draft.disabledTypes ?? []} onChange={(d) => setDraft({ ...draft, disabledTypes: d })} jurisdiction={draft.jurisdiction} />
      <CheckboxInput label="Lock: users can't change these switches" value={!!draft.locked} onChange={(locked) => setDraft({ ...draft, locked })} />
      <HStack>
        <Button label="save for the organisation" variant="primary" onClick={save} />
      </HStack>
    </SettingsSection>
  );
}

function GeneralSections() {
  const showToast = useToast();
  const [s, setS] = useState<Settings | null>(null);
  useEffect(() => void loadSettings().then(setS), []);
  if (!s) return null;
  const set =
    <K extends keyof Settings>(k: K) =>
    (v: Settings[K]) =>
      setS({ ...s, [k]: v });
  const save = async () => {
    // The type switches and the law are saved by their own section: don't overwrite them with this page's older copy.
    const { disabledTypes: _types, jurisdiction: _law, ...own } = s;
    await saveSettings({ ...(await loadSettings()), ...own, allowList: s.allowList.map((x) => x.trim()).filter(Boolean) });
    showToast({ body: 'Saved.', uniqueID: 'saved' });
  };

  return (
    <>
      <SettingsSection title="Names in context" help="Runs on this computer in German, French, Italian and English. Bundled with limenn.">
        <CheckboxInput label="Find names, organisations and places from context" value={s.enableNer} onChange={set('enableNer')} />
        <NumberInput
          label="Accept threshold"
          description="Detections below this score are not replaced automatically; select them in the side panel to protect them."
          value={s.nerThreshold}
          onChange={set('nerThreshold')}
          min={0}
          max={1}
          step={0.01}
        />
      </SettingsSection>
      <Divider />
      <SettingsSection title="General" help="How much limenn replaces, and what it remembers.">
        <TextArea label="Never redact" description="One per line." value={s.allowList.join('\n')} onChange={(v) => set('allowList')(v.split('\n'))} rows={4} />
        <Selector
          label="Next-generation detector"
          description="A second compact model on this computer's processor. Catches more names, addresses, IDs and health details. Nothing is sent anywhere."
          options={NEXT_GEN}
          value={s.nextGen}
          onChange={(v) => v && set('nextGen')(v as Settings['nextGen'])}
        />
        <Selector label="Money amounts" options={MONEY} value={s.financialPolicy} onChange={(v) => v && set('financialPolicy')(v as Settings['financialPolicy'])} />
        <CheckboxInput
          label="Remember the placeholder vault after a restart"
          description="Off: the vault lives only for this session; older answers then keep their placeholders."
          value={s.persistMapping}
          onChange={set('persistMapping')}
        />
        <CheckboxInput
          label="Send Word, Excel and PowerPoint as cleaned copies"
          description="The assistant gets the same file with placeholders, so layout, styles, tables and charts stay. Off: a cleaned text file. Pictures inside are sent as they are."
          value={s.sameFormat}
          onChange={set('sameFormat')}
        />
        <CheckboxInput
          label={IS_MAC_APP ? 'Projects (beta)' : 'Document vault (beta)'}
          description="Link a folder whose documents are prepared ahead of time. Not available in Firefox."
          value={s.docVault}
          onChange={set('docVault')}
        />
        <HStack>
          <Button label="save settings" variant="primary" onClick={save} />
        </HStack>
      </SettingsSection>
    </>
  );
}

function FeedbackSection() {
  const [kind, setKind] = useState<FeedbackKind>(Object.keys(FEEDBACK_KINDS)[0] as FeedbackKind);
  const [text, setText] = useState('');
  const [info, setInfo] = useState(true);
  const empty = !text.trim();
  const found = useMemo(() => [...new Set(detectRegex(text).filter((e) => WARN_TYPES.has(e.type)).map((e) => e.text))], [text]);
  const options = Object.entries(FEEDBACK_KINDS).map(([value, label]) => ({ value, label }));

  return (
    <SettingsSection id="feedback" title="Feedback" help="limenn doesn't send anything itself. Your message opens in your own mail app or on GitHub, and you send it from there.">
      <Selector label="What is it about?" options={options} value={kind} onChange={(v) => v && setKind(v as FeedbackKind)} />
      <TextArea
        label="Your message"
        value={text}
        onChange={setText}
        rows={5}
        maxLength={1500}
        placeholder="What happened, what you expected, or what you'd like. Please describe personal data instead of pasting it."
      />
      {found.length > 0 && (
        <Banner
          status="warning"
          title="This looks like personal data"
          description={`${found.slice(0, 3).map((s) => `“${s}”`).join(', ')}${found.length > 3 ? ' …' : ''}. Please describe it instead, especially in a public GitHub issue.`}
        />
      )}
      <CheckboxInput label="Include app version and platform" description={buildInfo()} value={info} onChange={setInfo} />
      <HStack gap={3} wrap="wrap">
        <Link href={empty ? undefined : feedbackMailto(kind, text, info)} isDisabled={empty} isExternalLink>send by e-mail (private)</Link>
        <Link href={empty ? undefined : feedbackIssueUrl(kind, text, info)} isDisabled={empty} isExternalLink>open a GitHub issue (public)</Link>
      </HStack>
    </SettingsSection>
  );
}

function AdminOnly() {
  const { account } = useOrg();
  if (account?.role !== 'admin') return null;
  return (
    <>
      <Divider />
      <OrgSection />
    </>
  );
}

export default function SettingsPage() {
  const version = `version ${chrome.runtime.getManifest().version} · ${IS_MAC_APP ? 'Mac app' : IS_FIREFOX ? 'Firefox' : 'Chrome'} build`;

  // Other pages (the workspace's "feedback" link) can ask for a section; the page may already be open.
  useEffect(() => {
    const open = async () => {
      const { [OPEN_SECTION_KEY]: section } = await chrome.storage.session.get(OPEN_SECTION_KEY);
      if (section !== 'feedback' && section !== 'license') return;
      await chrome.storage.session.remove(OPEN_SECTION_KEY);
      document.getElementById(section)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    if (location.hash === '#feedback' || location.hash === '#license') document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
    void open();
    const onChange = (c: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'session' && c[OPEN_SECTION_KEY]?.newValue) void open();
    };
    chrome.storage.onChanged.addListener(onChange);
    return () => chrome.storage.onChanged.removeListener(onChange);
  }, []);

  return (
    <Layout
      contentWidth={920}
      content={
        <LayoutContent role="main" padding={6}>
          <VStack gap={6}>
            <VStack gap={1}>
              <Text type="supporting" color="accent">limenn · privacy shield</Text>
              <Heading level={1}>Settings</Heading>
              <Text color="secondary">
                {IS_MAC_APP
                  ? 'Detection runs on this Mac: the models ship with limenn, and your documents and real values never leave it. limenn\'s server gets usage counts and, if development support is on, the cleaned text (see Account).'
                  : 'Everything runs on this computer. limenn makes no network requests: the detection models ship with it, and your text and files never leave this device.'}
              </Text>
            </VStack>
            <ProtectedSection />
            <Divider />
            <TypesSection />
            {IS_MAC_APP && <AdminOnly />}
            <Divider />
            <GeneralSections />
            <Divider />
            <FeedbackSection />
            <Divider />
            <SettingsSection id="license" title="License: noncommercial use only" help="PolyForm Noncommercial 1.0.0">
              <Grid columns={{ minWidth: 200, max: 2 }} gap={4}>
                <Card>
                  <VStack gap={1}>
                    <HStack><Badge label="free" variant="info" /></HStack>
                    <Text type="supporting">Personal use, study and hobby projects, research, education, non-profits, and public institutions.</Text>
                  </VStack>
                </Card>
                <Card>
                  <VStack gap={1}>
                    <HStack><Badge label="needs a license" variant="error" /></HStack>
                    <Text type="supporting">Any use at or for a business: companies, law and medical practices, freelance and client work, also on a trial basis.</Text>
                  </VStack>
                </Card>
              </Grid>
              <HStack gap={3} wrap="wrap">
                <Link href={licenseMailto()} isExternalLink>ask for a commercial license</Link>
                <Link href={`${REPO}/blob/main/LICENSE`} isExternalLink>full license text</Link>
              </HStack>
            </SettingsSection>
            <Divider />
            <SettingsSection title="About" help={version}>
              <Text type="supporting">limenn removes personal data from what you send to ChatGPT, Claude and Grok, on this computer, and puts it back into the answers. It reduces, but cannot guarantee to remove, all personal data. Not legal advice; not affiliated with OpenAI, Anthropic or xAI.</Text>
              <HStack gap={3} wrap="wrap">
                <Link href="https://limenn.io" isExternalLink>limenn.io</Link>
                <Link href={`${REPO}/releases`} isExternalLink>releases & changes</Link>
                <Link href={`${REPO}/blob/main/DISCLAIMER.md`} isExternalLink>disclaimer</Link>
                <Link href={`${REPO}/blob/main/PRIVACY.md`} isExternalLink>privacy</Link>
                <Link href={`${REPO}/blob/main/THIRD_PARTY_NOTICES.md`} isExternalLink>licenses</Link>
              </HStack>
            </SettingsSection>
          </VStack>
        </LayoutContent>
      }
    />
  );
}
