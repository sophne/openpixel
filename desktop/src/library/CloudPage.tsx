/* OpenPixel Cloud in the app: the "OpenPixel Cloud" section of the Home sidebar (a place per signed-in server: your
   own files and each team's), the Connect / Sign in / Create account dialog (#cloud-dialog), and Home ▸ Cloud: a
   place's files (open, rename, duplicate, move, trash, Save to Cloud), or the list of servers and accounts.
   The app does all the talking (host/cloud, `{kind:'cloud', action}`); the page names servers by id and never sees a
   token. Social sign-in ("Continue with Google") and two-step sign-in finish in the browser with a code: the
   server's own /device page signs the person in there, and this app picks the session up by the device code. */
import { Fragment, memo, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { askConfirm, askName, closeMenus, closeModals, Modal, onMenuButton, openModal, toast } from '../kit';
import { $ } from '../lib/dom';
import { hasHost, post } from '../lib/host';
import { Icon } from '../lib/icons';
import { changed, store, useStore } from '../lib/store';
import { homeTop, openHomePage } from './homePage';

export interface CloudServerView { id: string; name: string; origin: string; builtIn: boolean; signedIn: boolean }
export interface CloudAccount { name: string; email: string; twoFactor: boolean; teams: { id: string; name: string; role: string }[] }
/** What a server says about itself (its /.well-known/openpixel-cloud), as host/cloud passes it on. */
interface ServerInfo { name: string; origin: string; signups: 'open' | 'invite' | 'closed'; auth: { social: string[] } }
interface Device { server: string; userCode: string; verificationUri: string; interval: number }
/** A place on a server: the person's own files (`me`) or a team's (cloud/src/contract Space). */
export interface CloudSpace { id: string; kind: 'personal' | 'team'; name: string; role: 'owner' | 'admin' | 'editor' | 'viewer'; usedBytes: number; limitBytes: number }
/** A file in the Cloud (cloud/src/contract CloudDocument). */
export interface CloudDoc { id: string; space: string; name: string; kind: 'sprite' | 'model' | 'canvas'; revision: number; size: number; updatedAt: string; deletedAt: string | null; role: CloudSpace['role'] }

type Step = 'choose' | 'url' | 'confirm' | 'signIn' | 'signUp' | 'checkEmail' | 'forgot' | 'forgotSent' | 'device';
interface Dialog {
  step: Step;
  /** On "choose": the server picked, or 'new' for "Your team's server". */
  choice: string;
  /** The server being signed in to (from "signIn" on). */
  server: CloudServerView | null;
  info: ServerInfo | null;
  /** On "confirm": the server the person typed, before it is added. */
  pending: ServerInfo | null;
  /** The address typed on "url", and the email typed on the forms (kept between steps). */
  url: string;
  email: string;
  note: string;
  busy: boolean;
}

export const cloudState = store({
  servers: null as CloudServerView[] | null,
  /** False where the system has no protected storage (Linux without a keyring): sign-ins last until OpenPixel quits. */
  tokensKept: true,
  accounts: {} as Record<string, CloudAccount | undefined>,
  device: null as Device | null,
  dialog: null as Dialog | null,
  /** Why the list could not be read (no app, the browser preview). */
  problem: '',
  /** Each signed-in server's places. */
  spaces: {} as Record<string, CloudSpace[] | undefined>,
  /** The place Home ▸ Cloud shows (null: the servers and accounts). */
  place: null as { server: string; space: string } | null,
  trash: false,
  docs: null as CloudDoc[] | null,
  docsProblem: '',
});

const cloud = (action: string, extra: Record<string, unknown> = {}): Promise<any> => post({ kind: 'cloud', action, ...extra });
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error: /, '');
const host = (origin: string): string => origin.replace(/^https?:\/\//, '');
const SOCIAL: Record<string, { label: string; icon: string }> = {
  google: { label: 'Google', icon: 'google-logo' },
  apple: { label: 'Apple', icon: 'apple-logo' },
  github: { label: 'GitHub', icon: 'github' },
};
const SUBTITLE = 'Keep files in sync across devices and invite people to edit with you.';

export async function loadCloud(): Promise<void> {
  if (!hasHost) {
    cloudState.problem = 'OpenPixel Cloud is part of the desktop app.';
    changed(cloudState);
    return;
  }
  try {
    const r = await cloud('servers');
    cloudState.servers = r.servers;
    cloudState.tokensKept = r.tokensKept;
    cloudState.problem = '';
  } catch (e) {
    cloudState.problem = message(e);
  }
  changed(cloudState);
  for (const s of cloudState.servers ?? []) {
    if (s.signedIn && !cloudState.accounts[s.id]) void loadAccount(s.id);
  }
}

async function loadAccount(server: string): Promise<void> {
  try {
    cloudState.accounts = { ...cloudState.accounts, [server]: await cloud('account', { server }) };
    void loadSpaces(server);
  } catch (e) {
    cloudState.accounts = { ...cloudState.accounts, [server]: undefined };
    toast(message(e));
    try { cloudState.servers = (await cloud('servers')).servers; } catch { /* keeps the last list */ }
  }
  changed(cloudState);
}

// ---- Places and files ----------------------------------------------------------------------------------------------

async function loadSpaces(server: string): Promise<void> {
  try {
    cloudState.spaces = { ...cloudState.spaces, [server]: (await cloud('spaces', { server })).spaces };
  } catch {
    cloudState.spaces = { ...cloudState.spaces, [server]: undefined };
  }
  changed(cloudState);
}

async function loadDocs(): Promise<void> {
  const p = cloudState.place;
  if (!p) return;
  try {
    const r = await cloud('documents', { server: p.server, space: p.space, trash: cloudState.trash });
    if (cloudState.place !== p) return; // another place was picked meanwhile
    cloudState.docs = r.documents;
    cloudState.docsProblem = '';
  } catch (e) {
    cloudState.docs = [];
    cloudState.docsProblem = message(e);
  }
  changed(cloudState);
}

/** Shows a place's files on Home ▸ Cloud. */
export function openPlace(server: string, space: string): void {
  const same = cloudState.place?.server === server && cloudState.place.space === space;
  cloudState.place = { server, space };
  if (!same) { cloudState.docs = null; cloudState.trash = false; }
  changed(cloudState);
  openHomePage('cloud');
  void reloadPlace();
}

function showAccounts(): void {
  cloudState.place = null;
  changed(cloudState);
  openHomePage('cloud');
}

function setTrash(on: boolean): void {
  cloudState.trash = on;
  cloudState.docs = null;
  changed(cloudState);
  void loadDocs();
}

/** After a change: the list and the place's usage again. */
async function reloadPlace(): Promise<void> {
  const p = cloudState.place;
  await Promise.all([loadDocs(), p ? loadSpaces(p.server) : null]);
}

async function docCall(action: string, d: CloudDoc, extra: Record<string, unknown> = {}, done?: string): Promise<void> {
  closeMenus();
  const p = cloudState.place;
  if (!p) return;
  try {
    await cloud(action, { server: p.server, doc: d.id, ...extra });
    if (done) toast(done);
  } catch (e) {
    toast(message(e));
  }
  await reloadPlace();
}

async function openDoc(d: CloudDoc): Promise<void> {
  const p = cloudState.place;
  if (!p || d.deletedAt) return;
  try { await cloud('open', { server: p.server, doc: d.id }); } catch (e) { toast(message(e)); }
}

async function renameDoc(d: CloudDoc): Promise<void> {
  closeMenus();
  const name = await askName('Rename file', 'Rename', d.name, 'File name');
  if (name && name.trim() && name.trim() !== d.name) await docCall('rename', d, { name: name.trim() });
}

async function purgeDoc(d: CloudDoc): Promise<void> {
  closeMenus();
  if (!(await askConfirm(`Delete “${d.name}” for good?`, 'It and its version history are deleted from the server. This can’t be undone.', 'Delete'))) return;
  await docCall('purge', d, {}, `“${d.name}” was deleted.`);
}

/** Save to Cloud: a copy of the file open in the editor goes into this place. */
async function saveHere(space: CloudSpace): Promise<void> {
  const p = cloudState.place;
  if (!p) return;
  try {
    const doc = (await cloud('saveToCloud', { server: p.server, space: p.space })) as CloudDoc;
    toast(`A copy of “${doc.name}” is now in ${space.name}.`);
  } catch (e) {
    toast(message(e));
  }
  await reloadPlace();
}

const canWrite = (role: string) => role !== 'viewer';
const KIND: Record<CloudDoc['kind'], { icon: string; label: string }> = {
  sprite: { icon: 'image', label: '2D' },
  model: { icon: 'box', label: '3D' },
  canvas: { icon: 'layout-grid', label: 'Canvas' },
};

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString();
}

function DocRow({ d, spaces }: { d: CloudDoc; spaces: CloudSpace[] }): ReactElement {
  const menu = `cloud-doc-menu-${d.id}`;
  const k = KIND[d.kind];
  const targets = spaces.filter((s) => s.id !== d.space && canWrite(s.role));
  const write = canWrite(d.role);
  return (
    <li className="cloud-doc" data-doc={d.id}>
      <button type="button" className="cloud-doc-open" disabled={!!d.deletedAt} title={d.deletedAt ? undefined : `Open ${d.name}`} onClick={() => { void openDoc(d); }}>
        <span className="cloud-doc-icon"><Icon name={k.icon} /></span>
        <span className="cloud-doc-name ellipsis">{d.name}</span>
        <span className="cloud-doc-meta">{k.label} · {formatBytes(d.size)} · {ago(d.deletedAt ?? d.updatedAt)}</span>
      </button>
      {write ? (
        <div className="menu right" id={menu}>
          <button type="button" className="btn small icon" data-menu={menu} title="More" aria-label={`More for ${d.name}`} onClick={onMenuButton}><Icon name="ellipsis" /></button>
          <div className="menu-list">
            {d.deletedAt ? (
              <>
                <div data-cloud="restore" onClick={() => { void docCall('restore', d, {}, `“${d.name}” is back.`); }}><Icon name="archive-restore" />Restore</div>
                {d.role === 'owner' || d.role === 'admin' ? <><hr /><div data-cloud="purge" className="danger" onClick={() => { void purgeDoc(d); }}><Icon name="trash-2" />Delete for good…</div></> : null}
              </>
            ) : (
              <>
                <div data-cloud="open" onClick={() => { closeMenus(); void openDoc(d); }}><Icon name="folder-open" />Open</div>
                <div data-cloud="rename" onClick={() => { void renameDoc(d); }}><Icon name="pencil" />Rename…</div>
                <div data-cloud="duplicate" onClick={() => { void docCall('duplicate', d, {}, `Made a copy of “${d.name}”.`); }}><Icon name="copy" />Duplicate</div>
                {targets.length ? <hr /> : null}
                {targets.map((t) => (
                  <div key={t.id} data-cloud="move" data-to={t.id} onClick={() => { void docCall('move', d, { space: t.id }, `Moved “${d.name}” to ${t.name}.`); }}><Icon name="folder-input" />Move to {t.name}</div>
                ))}
                <hr />
                <div data-cloud="trash" className="danger" onClick={() => { void docCall('trash', d, {}, `“${d.name}” is in the trash.`); }}><Icon name="trash-2" />Move to trash</div>
              </>
            )}
          </div>
        </div>
      ) : null}
    </li>
  );
}

/** One place's files: #cloud-files. */
function PlaceFiles({ place }: { place: { server: string; space: string } }): ReactElement {
  const { spaces, servers, docs, trash, docsProblem } = useStore(cloudState);
  const list = spaces[place.server] ?? [];
  const space = list.find((s) => s.id === place.space);
  const server = servers?.find((s) => s.id === place.server);
  if (!server?.signedIn) return <p className="cloud-note">Sign in to {server?.name ?? 'this server'} to see these files.</p>;
  const pct = space && space.limitBytes ? Math.min(100, Math.round((space.usedBytes / space.limitBytes) * 100)) : 0;
  return (
    <section id="cloud-files" aria-label={space ? `${space.name} on ${server.name}` : 'Files'}>
      <div className="cloud-files-head">
        <div className="cloud-title">
          <div className="t">{space?.name ?? '…'}</div>
          <div className="s">{server.name}{space ? ` · ${formatBytes(space.usedBytes)} of ${formatBytes(space.limitBytes)} used` : ''}</div>
          {space ? <div className="cloud-usage" role="meter" aria-label="Storage used" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${pct}%` }} /></div> : null}
        </div>
        <div className="seg cloud-seg" role="group" aria-label="Show">
          <button type="button" className={trash ? '' : 'on'} aria-pressed={!trash} onClick={() => setTrash(false)}>Files</button>
          <button type="button" className={trash ? 'on' : ''} aria-pressed={trash} id="cloud-trash" onClick={() => setTrash(true)}>Trash</button>
        </div>
        {space && canWrite(space.role) && !trash ? (
          <button type="button" className="btn primary haptic" id="cloud-save-here" title="Save a copy of the file open in the editor here" onClick={() => { void saveHere(space); }}>
            <Icon name="upload" />Save current file here
          </button>
        ) : null}
      </div>
      {docsProblem ? <p className="cloud-note">{docsProblem}</p> : null}
      {docs === null ? <p className="cloud-note">Loading…</p>
        : docs.length === 0 ? (
          <p className="cloud-note cloud-empty">{trash ? 'The trash is empty. Files stay here for 30 days before they are deleted.' : space && canWrite(space.role) ? 'No files here yet. Open a file and choose “Save current file here”.' : 'No files here yet.'}</p>
        ) : (
          <ul className="cloud-docs">{docs.map((d) => <DocRow key={d.id} d={d} spaces={list} />)}</ul>
        )}
    </section>
  );
}

// ---- The dialog ------------------------------------------------------------------------------------------------

function dialog(): Dialog {
  return cloudState.dialog ?? { step: 'choose', choice: 'openpixel', server: null, info: null, pending: null, url: '', email: '', note: '', busy: false };
}
function setDialog(patch: Partial<Dialog>): void {
  cloudState.dialog = { ...dialog(), note: '', ...patch };
  changed(cloudState);
}

/** "Sign in…": Connect to OpenPixel Cloud, from the start (or straight to a server's sign-in, or to typing an address). */
export async function openCloudSignIn(start: { server?: CloudServerView; addServer?: boolean } = {}): Promise<void> {
  if (!cloudState.servers) await loadCloud();
  cloudState.device = null;
  cloudState.dialog = null;
  setDialog({ step: start.addServer ? 'url' : 'choose', choice: cloudState.servers?.[0]?.id ?? 'openpixel' });
  openModal('#cloud-dialog');
  if (start.server) await chooseServer(start.server);
}

/** Continue on "choose" (or a server picked elsewhere): what the server offers, then its sign-in. */
async function chooseServer(s: CloudServerView): Promise<void> {
  setDialog({ busy: true, server: s });
  try {
    const info = await cloud('discover', { server: s.id }) as ServerInfo;
    setDialog({ step: 'signIn', server: s, info, busy: false });
  } catch (e) {
    setDialog({ busy: false, note: `${host(s.origin)} can't be reached right now: ${message(e)}` });
  }
}

/** Continue on "url": what the server at that address says it is, then the person's yes. */
async function inspectUrl(url: string): Promise<void> {
  setDialog({ busy: true, url });
  try {
    const look = await cloud('inspect', { url }) as ServerInfo & { known: boolean };
    if (look.known) {
      await loadCloud();
      const s = cloudState.servers?.find((x) => x.origin === look.origin);
      if (s) { setDialog({ step: 'signIn', server: s, info: look, busy: false }); return; }
    }
    setDialog({ step: 'confirm', pending: look, busy: false });
  } catch (e) {
    setDialog({ busy: false, note: message(e) });
  }
}

async function addPending(): Promise<void> {
  const p = dialog().pending;
  if (!p) return;
  setDialog({ busy: true });
  try {
    const s = await cloud('add', { url: p.origin, confirmed: true }) as CloudServerView;
    await loadCloud();
    setDialog({ step: 'signIn', server: s, info: p, pending: null, busy: false });
  } catch (e) {
    setDialog({ busy: false, note: message(e) });
  }
}

async function signedIn(server: string, account: CloudAccount): Promise<void> {
  cloudState.accounts = { ...cloudState.accounts, [server]: account };
  cloudState.dialog = null;
  cloudState.device = null;
  closeModals();
  toast(`Signed in as ${account.email}`);
  await Promise.all([loadCloud(), loadSpaces(server)]);
}

/** "Continue with Google", and two-step sign-in: the server's /device page in the browser, a code to match here. */
async function startDevice(note = '', provider?: string): Promise<void> {
  const s = dialog().server;
  if (!s) return;
  setDialog({ busy: true });
  try {
    const r = await cloud('deviceStart', { server: s.id });
    cloudState.device = { server: s.id, userCode: r.userCode, verificationUri: r.verificationUri, interval: r.interval };
    setDialog({ step: 'device', busy: false, note });
    await cloud('openVerification', { server: s.id, provider });
  } catch (e) {
    setDialog({ busy: false, note: message(e) });
  }
}

/** While a code is shown: asks the app every few seconds whether it was approved in the browser. */
function useDevicePolling(device: Device | null): void {
  useEffect(() => {
    if (!device) return undefined;
    let stop = false;
    let timer = 0;
    const tick = (wait: number) => {
      timer = window.setTimeout(async () => {
        if (stop) return;
        let r: { state: string; interval?: number; account?: CloudAccount };
        try {
          r = await cloud('devicePoll', { server: device.server });
        } catch (e) {
          r = { state: 'failed', interval: 0 };
          toast(message(e));
        }
        if (stop) return;
        if (r.state === 'pending') { tick((r.interval ?? device.interval) * 1000); return; }
        cloudState.device = null;
        if (r.state === 'signedIn' && r.account) { await signedIn(device.server, r.account); return; }
        const note = r.state === 'denied' ? 'Sign-in was denied in the browser.' : 'The code expired. Start again to get a new one.';
        if (cloudState.dialog) setDialog({ step: 'signIn', note });
        else { toast(note); changed(cloudState); }
      }, wait);
    };
    tick(device.interval * 1000);
    return () => { stop = true; clearTimeout(timer); };
  }, [device]);
}

const formData = (e: FormEvent<HTMLFormElement>): Record<string, string> =>
  Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v)]));

async function submitSignIn(e: FormEvent<HTMLFormElement>): Promise<void> {
  e.preventDefault();
  const d = dialog();
  if (!d.server || d.busy) return;
  const { email = '', password = '' } = formData(e);
  setDialog({ busy: true, email });
  try {
    const r = await cloud('signIn', { server: d.server.id, email, password });
    if (r.twoFactor) await startDevice('This account has two-step sign-in. Finish signing in in your browser.');
    else if (r.verifyEmail) setDialog({ step: 'checkEmail', busy: false });
    else if (r.signedIn) await signedIn(d.server.id, r.account);
  } catch (err) {
    setDialog({ busy: false, note: message(err) });
  }
}

async function submitSignUp(e: FormEvent<HTMLFormElement>): Promise<void> {
  e.preventDefault();
  const d = dialog();
  if (!d.server || d.busy) return;
  const { name = '', email = '', password = '' } = formData(e);
  setDialog({ busy: true, email });
  try {
    await cloud('signUp', { server: d.server.id, name, email, password });
    setDialog({ step: 'checkEmail', busy: false });
  } catch (err) {
    setDialog({ busy: false, note: message(err) });
  }
}

async function submitForgot(e: FormEvent<HTMLFormElement>): Promise<void> {
  e.preventDefault();
  const d = dialog();
  if (!d.server || d.busy) return;
  const { email = '' } = formData(e);
  setDialog({ busy: true, email });
  try {
    await cloud('forgotPassword', { server: d.server.id, email });
    setDialog({ step: 'forgotSent', busy: false });
  } catch (err) {
    setDialog({ busy: false, note: message(err) });
  }
}

/** Keys typed in the dialog's fields stay there (not the editor's shortcuts); Escape still closes it. */
function fieldKeys(e: KeyboardEvent): void {
  e.stopPropagation();
  if (e.key === 'Escape') closeModals();
}

function PasswordField({ name, label, hint, autoComplete, minLength, aside }: {
  name: string; label: string; hint?: string; autoComplete: string; minLength: number; aside?: ReactNode;
}): ReactElement {
  const [shown, setShown] = useState(false);
  return (
    <div className="cd-field">
      <div className="cd-label"><label htmlFor={`cd-${name}`}>{label}</label>{aside}</div>
      <div className="cd-pass">
        <input id={`cd-${name}`} className="field" name={name} type={shown ? 'text' : 'password'} autoComplete={autoComplete}
          required minLength={minLength} maxLength={256} placeholder={hint} spellCheck={false} />
        <button type="button" className="cd-eye" aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown}
          onClick={() => setShown(!shown)}><Icon name={shown ? 'eye-off' : 'eye'} /></button>
      </div>
    </div>
  );
}

function Field({ name, label, type = 'text', autoComplete, placeholder, value, autoFocus, maxLength = 320 }: {
  name: string; label: string; type?: string; autoComplete: string; placeholder?: string; value?: string; autoFocus?: boolean; maxLength?: number;
}): ReactElement {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (autoFocus) ref.current?.focus(); }, [autoFocus]);
  return (
    <div className="cd-field">
      <div className="cd-label"><label htmlFor={`cd-${name}`}>{label}</label></div>
      <input ref={ref} id={`cd-${name}`} className="field" name={name} type={type} autoComplete={autoComplete} placeholder={placeholder}
        defaultValue={value} required maxLength={maxLength} spellCheck={false} />
    </div>
  );
}

/** The dialog's frame: title, subtitle, close button, body and footer (as in every step). */
function Frame({ title, subtitle, children, footer, onSubmit }: {
  title: string; subtitle?: string; children: ReactNode; footer: ReactNode; onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
}): ReactElement {
  const { dialog: d } = useStore(cloudState);
  const body = (
    <>
      <div className="cd-body">
        {children}
        {d?.note ? <p className="cd-note" role="alert">{d.note}</p> : null}
      </div>
      <footer className="cd-foot">{footer}</footer>
    </>
  );
  return (
    <>
      <header className="cd-head">
        <div>
          <h2 id="cloud-dialog-title">{title}</h2>
          {subtitle ? <p className="cd-sub">{subtitle}</p> : null}
        </div>
        <button type="button" className="cd-close" aria-label="Close" data-close=""><Icon name="x" size={18} /></button>
      </header>
      {onSubmit ? <form className="cd-wrap" onSubmit={onSubmit} onKeyDown={fieldKeys}>{body}</form> : <div className="cd-wrap" onKeyDown={fieldKeys}>{body}</div>}
    </>
  );
}

const back = (step: Step) => () => setDialog({ step });
const Back = ({ to, label = 'Back' }: { to: Step | 'close'; label?: string }): ReactElement =>
  to === 'close'
    ? <button type="button" className="btn ghost" data-close="">{label}</button>
    : <button type="button" className="btn ghost" onClick={back(to)}>{label}</button>;
const Primary = ({ label, busy, onClick }: { label: string; busy: boolean; onClick?: () => void }): ReactElement =>
  <button type={onClick ? 'button' : 'submit'} className="btn primary haptic" disabled={busy} onClick={onClick}>{busy ? 'Please wait…' : label}</button>;

function ChooseStep({ d }: { d: Dialog }): ReactElement {
  const { servers } = useStore(cloudState);
  const list = servers ?? [];
  const card = (id: string, icon: string, title: string, sub: string) => (
    <label key={id} className={`cd-choice${d.choice === id ? ' on' : ''}`}>
      <span className="cd-choice-icon"><Icon name={icon} size={20} /></span>
      <span className="cd-choice-text"><span className="t">{title}</span><span className="s">{sub}</span></span>
      <input type="radio" name="cloud-server" value={id} checked={d.choice === id} onChange={() => setDialog({ choice: id })} />
    </label>
  );
  const go = () => {
    if (d.choice === 'new') { setDialog({ step: 'url' }); return; }
    const s = list.find((x) => x.id === d.choice);
    if (s) void chooseServer(s);
  };
  return (
    <Frame title="Connect to OpenPixel Cloud" subtitle={SUBTITLE}
      footer={<><Back to="close" label="Cancel" /><Primary label="Continue" busy={d.busy} onClick={go} /></>}>
      <div className="cd-choices" role="radiogroup" aria-label="Server">
        {list.map((s) => s.builtIn
          ? card(s.id, 'cloud', s.name, `Hosted by OpenPixel · ${host(s.origin)}`)
          : card(s.id, 'server', s.name, `Self-hosted · ${host(s.origin)}`))}
        {card('new', 'server', 'Your team’s server', 'A self-hosted OpenPixel Cloud')}
      </div>
    </Frame>
  );
}

function UrlStep({ d }: { d: Dialog }): ReactElement {
  return (
    <Frame title="Connect to your team’s server" subtitle="Type the address of your team’s OpenPixel Cloud. Ask whoever runs it if you don’t know it."
      onSubmit={(e) => { e.preventDefault(); void inspectUrl(formData(e).url ?? ''); }}
      footer={<><Back to={cloudState.servers?.length ? 'choose' : 'close'} /><Primary label="Continue" busy={d.busy} /></>}>
      <Field name="url" label="Server address" type="text" autoComplete="url" placeholder="https://cloud.example.com" value={d.url} autoFocus maxLength={2048} />
    </Frame>
  );
}

function ConfirmStep({ d }: { d: Dialog }): ReactElement {
  const p = d.pending as ServerInfo;
  return (
    <Frame title={`Add “${p.name}”?`} subtitle={`At ${p.origin}`}
      footer={<><Back to="url" /><Primary label="Add server" busy={d.busy} onClick={() => { void addPending(); }} /></>}>
      <p className="cd-text">OpenPixel will sign in to and send your work to <b>{host(p.origin)}</b>. Only add a server you or your team trust.</p>
    </Frame>
  );
}

function SignInStep({ d }: { d: Dialog }): ReactElement {
  const s = d.server as CloudServerView;
  const info = d.info;
  const social = (info?.auth.social ?? []).filter((p) => SOCIAL[p]);
  const canSignUp = info?.signups === 'open';
  return (
    <Frame title={`Sign in to ${s.builtIn ? 'OpenPixel Cloud' : s.name}`} subtitle={s.builtIn ? SUBTITLE : `${host(s.origin)} · ${SUBTITLE}`}
      onSubmit={(e) => { void submitSignIn(e); }}
      footer={<>
        {canSignUp ? <button type="button" className="btn link cd-alt" onClick={back('signUp')}>Create account</button> : null}
        <Back to={s.builtIn || cloudState.servers?.some((x) => !x.builtIn) ? 'choose' : 'url'} />
        <Primary label="Sign in" busy={d.busy} />
      </>}>
      {social.length ? (
        <>
          <div className="cd-social">
            {social.map((p) => (
              <button key={p} type="button" className="cd-social-btn" disabled={d.busy} onClick={() => { void startDevice('', p); }}>
                <Icon name={SOCIAL[p].icon} size={18} /><span>Continue with {SOCIAL[p].label}</span><Icon name="arrow-up-right" className="cd-ext" />
              </button>
            ))}
          </div>
          <div className="cd-or"><span>or</span></div>
        </>
      ) : null}
      <Field name="email" label="Email" type="email" autoComplete="username" placeholder="you@example.com" value={d.email} autoFocus />
      <PasswordField name="password" label="Password" autoComplete="current-password" minLength={1}
        aside={<button type="button" className="btn link cd-forgot" onClick={back('forgot')}>Forgot password?</button>} />
    </Frame>
  );
}

function SignUpStep({ d }: { d: Dialog }): ReactElement {
  const s = d.server as CloudServerView;
  return (
    <Frame title={`Create your ${s.builtIn ? 'OpenPixel Cloud' : s.name} account`} subtitle={SUBTITLE}
      onSubmit={(e) => { void submitSignUp(e); }}
      footer={<><Back to="signIn" /><Primary label="Create account" busy={d.busy} /></>}>
      <Field name="name" label="Name" autoComplete="name" placeholder="Your name" autoFocus maxLength={100} />
      <Field name="email" label="Email" type="email" autoComplete="email" placeholder="you@example.com" value={d.email} />
      <PasswordField name="password" label="Password" hint="At least 10 characters" autoComplete="new-password" minLength={10} />
      <p className="cd-fine">By creating an account you agree to the terms of {host(s.origin)}.</p>
    </Frame>
  );
}

function CheckEmailStep({ d }: { d: Dialog }): ReactElement {
  return (
    <Frame title="Check your email" footer={<Primary label="Back to sign in" busy={false} onClick={back('signIn')} />}>
      <div className="cd-done"><span className="cd-done-icon"><Icon name="mail" size={22} /></span>
        <p className="cd-text">We sent a link to <b>{d.email || 'your address'}</b>. Open it to confirm your address, then come back and sign in.</p>
      </div>
      <p className="cd-fine">No email after a few minutes? Check your spam folder, or sign in again to get a new link.</p>
    </Frame>
  );
}

function ForgotStep({ d }: { d: Dialog }): ReactElement {
  return (
    <Frame title="Reset your password" subtitle="We’ll email you a link to choose a new one."
      onSubmit={(e) => { void submitForgot(e); }}
      footer={<><Back to="signIn" /><Primary label="Send link" busy={d.busy} /></>}>
      <Field name="email" label="Email" type="email" autoComplete="username" placeholder="you@example.com" value={d.email} autoFocus />
    </Frame>
  );
}

function ForgotSentStep({ d }: { d: Dialog }): ReactElement {
  return (
    <Frame title="Check your email" footer={<Primary label="Back to sign in" busy={false} onClick={back('signIn')} />}>
      <div className="cd-done"><span className="cd-done-icon"><Icon name="mail" size={22} /></span>
        <p className="cd-text">If there is an account for <b>{d.email}</b>, a link to choose a new password is on its way. It works for an hour.</p>
      </div>
    </Frame>
  );
}

function DeviceStep({ d }: { d: Dialog }): ReactElement {
  const { device } = useStore(cloudState);
  const s = d.server as CloudServerView;
  return (
    <Frame title="Finish in your browser" subtitle={`Your browser opened ${host(s.origin)}. Sign in there and approve this code.`}
      footer={<>
        <button type="button" className="btn link cd-alt" onClick={() => { void cloud('openVerification', { server: s.id }); }}>Open the page again</button>
        <button type="button" className="btn ghost" onClick={() => { cloudState.device = null; setDialog({ step: 'signIn' }); }}>Back</button>
      </>}>
      <p className="cd-code" aria-live="polite">{device?.userCode ?? '…'}</p>
      <p className="cd-fine cd-center"><span className="cd-spin" aria-hidden="true"></span>Waiting for you to approve it…</p>
    </Frame>
  );
}

/** #cloud-dialog: one dialog, its content set by the step. Mounted once by App. */
export const CloudDialog = memo(function CloudDialog(): ReactElement {
  const { dialog: d, device } = useStore(cloudState);
  useDevicePolling(device);
  // Closed by its ×, Escape or the backdrop: forget the step and stop waiting for a code.
  useEffect(() => {
    const bg = $('#cloud-dialog');
    const o = new MutationObserver(() => {
      if (!bg.classList.contains('open') && (cloudState.dialog || cloudState.device)) {
        cloudState.dialog = null;
        cloudState.device = null;
        changed(cloudState);
      }
    });
    o.observe(bg, { attributes: true, attributeFilter: ['class'] });
    return () => o.disconnect();
  }, []);
  const step = d?.step;
  return (
    <Modal id="cloud-dialog" className="cloud-dialog" labelledBy="cloud-dialog-title" width={460}>
      {!d ? null
        : step === 'choose' ? <ChooseStep d={d} />
        : step === 'url' ? <UrlStep d={d} />
        : step === 'confirm' && d.pending ? <ConfirmStep d={d} />
        : step === 'signIn' && d.server ? <SignInStep d={d} />
        : step === 'signUp' && d.server ? <SignUpStep d={d} />
        : step === 'checkEmail' ? <CheckEmailStep d={d} />
        : step === 'forgot' && d.server ? <ForgotStep d={d} />
        : step === 'forgotSent' ? <ForgotSentStep d={d} />
        : step === 'device' && d.server ? <DeviceStep d={d} />
        : null}
    </Modal>
  );
});

// ---- The sidebar section and Home ▸ Cloud ------------------------------------------------------------------------

/** "OpenPixel Cloud" in the Home sidebar: "Sign in…", or a place per signed-in server (your files, each team's),
    each opening its files on Home ▸ Cloud, and "Servers & accounts". */
export const CloudSide = memo(function CloudSide({ current }: { current: boolean }): ReactElement | null {
  const { servers, accounts, spaces, place } = useStore(cloudState);
  useEffect(() => { if (hasHost && !cloudState.servers) void loadCloud(); }, []);
  if (!hasHost) return null;
  const signed = (servers ?? []).filter((s) => s.signedIn);
  const nav = (on: boolean) => `home-nav${current && on ? ' on' : ''}`;
  return (
    <div className="side-sec" role="group" aria-labelledby="side-cloud-title">
      <div className="side-sec-title" id="side-cloud-title">OpenPixel Cloud</div>
      {signed.map((s) => (
        <Fragment key={s.id}>
          {signed.length > 1 ? <div className="side-sec-sub ellipsis" title={`${accounts[s.id]?.email ?? ''} · ${host(s.origin)}`}>{s.name}</div> : null}
          {(spaces[s.id] ?? []).map((sp) => {
            const on = place?.server === s.id && place.space === sp.id;
            return (
              <button key={sp.id} type="button" className={nav(on)} data-home="cloud" data-space={sp.id} aria-current={current && on ? 'page' : undefined}
                title={`${sp.name} · ${s.name}`} onClick={() => openPlace(s.id, sp.id)}>
                <Icon name={sp.kind === 'personal' ? 'folder' : 'folders'} /><span className="ellipsis">{sp.name}</span>
              </button>
            );
          })}
        </Fragment>
      ))}
      {signed.length ? (
        <button type="button" className={nav(place === null)} id="cloud-accounts" data-home="cloud" aria-current={current && place === null ? 'page' : undefined} onClick={showAccounts}>
          <Icon name="server" /><span className="ellipsis">Servers &amp; accounts</span>
        </button>
      ) : null}
      {signed.length ? null : (
        <button type="button" className="home-nav" id="cloud-sign-in" onClick={() => { void openCloudSignIn(); }}>
          <Icon name="log-in" />Sign in…
        </button>
      )}
    </div>
  );
});

/** Add server (the page header's button). */
export function addCloudServer(): void { void openCloudSignIn({ addServer: true }); }

async function removeServer(s: CloudServerView): Promise<void> {
  if (!(await askConfirm(`Remove “${s.name}”?`, `You are signed out of ${s.origin} and it leaves this list. Nothing on the server is deleted.`, 'Remove'))) return;
  try { await cloud('remove', { server: s.id }); } catch (e) { toast(message(e)); }
  await loadCloud();
}

async function signOut(s: CloudServerView): Promise<void> {
  try { await cloud('signOut', { server: s.id }); } catch (e) { toast(message(e)); }
  cloudState.accounts = { ...cloudState.accounts, [s.id]: undefined };
  cloudState.spaces = { ...cloudState.spaces, [s.id]: undefined };
  if (cloudState.place?.server === s.id) cloudState.place = null;
  await loadCloud();
}

function ServerCard({ s }: { s: CloudServerView }): ReactElement {
  const { accounts } = useStore(cloudState);
  const account = accounts[s.id];
  return (
    <section className="cloud-card" data-server={s.id} aria-label={`${s.name}, ${s.origin}`}>
      <div className="cloud-head">
        <span className="cd-choice-icon"><Icon name={s.builtIn ? 'cloud' : 'server'} size={20} /></span>
        <div className="cloud-title">
          <div className="t">{s.name}</div>
          <div className="s">{s.builtIn ? `Hosted by OpenPixel · ${host(s.origin)}` : `Self-hosted · ${host(s.origin)}`}</div>
        </div>
        {!s.builtIn ? <button type="button" className="btn small icon" title="Remove server" aria-label={`Remove ${s.name}`} onClick={() => { void removeServer(s); }}><Icon name="trash-2" /></button> : null}
      </div>
      {s.signedIn ? (
        <div className="cloud-body">
          <p>Signed in as <b>{account ? account.email : '…'}</b>{account && account.name ? ` (${account.name})` : ''}</p>
          {account && account.teams.length ? (
            <ul className="cloud-teams">{account.teams.map((t) => <li key={t.id}>{t.name} <span className="s">{t.role}</span></li>)}</ul>
          ) : account ? <p className="s">No teams yet.</p> : null}
          <div className="cloud-actions"><button type="button" className="btn outline haptic" onClick={() => { void signOut(s); }}><Icon name="log-out" />Sign out</button></div>
        </div>
      ) : (
        <div className="cloud-actions">
          <button type="button" className="btn primary haptic" onClick={() => { void openCloudSignIn({ server: s }); }}><Icon name="log-in" />Sign in…</button>
        </div>
      )}
    </section>
  );
}

/** #home-cloud-wrap: shown while Home ▸ Cloud is the page. Mounted by library/Home. */
export const CloudList = memo(function CloudList(): ReactElement {
  const { cloudView } = useStore(homeTop);
  const { servers, tokensKept, problem, place } = useStore(cloudState);
  if (place && servers) return <div id="home-cloud-wrap" hidden={!cloudView}><PlaceFiles place={place} /></div>;
  return (
    <div id="home-cloud-wrap" hidden={!cloudView}>
      {problem ? <p className="cloud-note">{problem}</p> : null}
      {servers && !tokensKept ? <p className="cloud-note">This system has no protected storage for sign-ins, so you stay signed in until OpenPixel quits.</p> : null}
      {servers ? <div id="home-cloud" className="cloud-grid">{servers.map((s) => <ServerCard key={s.id} s={s} />)}</div> : null}
    </div>
  );
});
