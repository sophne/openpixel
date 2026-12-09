/* OpenPixel Cloud in the app: the "OpenPixel Cloud" section of the Home sidebar, the Connect / Sign in / Create
   account dialog (#cloud-dialog), and Home ▸ Cloud, the list of servers and accounts.
   The app does all the talking (host/cloud, `{kind:'cloud', action}`); the page names servers by id and never sees a
   token. Social sign-in ("Continue with Google") and two-step sign-in finish in the browser with a code: the
   server's own /device page signs the person in there, and this app picks the session up by the device code. */
import { memo, useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react';
import { askConfirm, closeModals, Modal, openModal, toast } from '../kit';
import { $ } from '../lib/dom';
import { hasHost, post } from '../lib/host';
import { Icon } from '../lib/icons';
import { changed, store, useStore } from '../lib/store';
import { homeTop } from './homePage';

export interface CloudServerView { id: string; name: string; origin: string; builtIn: boolean; signedIn: boolean }
export interface CloudAccount { name: string; email: string; twoFactor: boolean; teams: { id: string; name: string; role: string }[] }
/** What a server says about itself (its /.well-known/openpixel-cloud), as host/cloud passes it on. */
interface ServerInfo { name: string; origin: string; signups: 'open' | 'invite' | 'closed'; auth: { social: string[] } }
interface Device { server: string; userCode: string; verificationUri: string; interval: number }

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
  } catch (e) {
    cloudState.accounts = { ...cloudState.accounts, [server]: undefined };
    toast(message(e));
    try { cloudState.servers = (await cloud('servers')).servers; } catch { /* keeps the last list */ }
  }
  changed(cloudState);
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
  await loadCloud();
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

/** "OpenPixel Cloud" in the Home sidebar: "Sign in…", or the accounts signed in (each opens Home ▸ Cloud). */
export const CloudSide = memo(function CloudSide({ onOpen, current }: { onOpen: () => void; current: boolean }): ReactElement | null {
  const { servers, accounts } = useStore(cloudState);
  useEffect(() => { if (hasHost && !cloudState.servers) void loadCloud(); }, []);
  if (!hasHost) return null;
  const signed = (servers ?? []).filter((s) => s.signedIn);
  return (
    <div className="side-sec" role="group" aria-labelledby="side-cloud-title">
      <div className="side-sec-title" id="side-cloud-title">OpenPixel Cloud</div>
      {signed.map((s) => (
        <button key={s.id} type="button" className={`home-nav${current ? ' on' : ''}`} data-home="cloud" aria-current={current ? 'page' : undefined}
          title={`${s.name} · ${host(s.origin)}`} onClick={onOpen}>
          <Icon name="cloud" /><span className="ellipsis">{accounts[s.id]?.email ?? s.name}</span>
        </button>
      ))}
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
  const { servers, tokensKept, problem } = useStore(cloudState);
  return (
    <div id="home-cloud-wrap" hidden={!cloudView}>
      {problem ? <p className="cloud-note">{problem}</p> : null}
      {servers && !tokensKept ? <p className="cloud-note">This system has no protected storage for sign-ins, so you stay signed in until OpenPixel quits.</p> : null}
      {servers ? <div id="home-cloud" className="cloud-grid">{servers.map((s) => <ServerCard key={s.id} s={s} />)}</div> : null}
    </div>
  );
});
