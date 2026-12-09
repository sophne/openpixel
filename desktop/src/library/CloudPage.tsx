/* Home ▸ Cloud: the OpenPixel Cloud servers this app knows (OpenPixel Cloud built in, and servers added by address),
   and signing in to each: email and password, a new account, or in the browser with a code (for two-step sign-in
   and social accounts). The app does all the talking (host/cloud, `{kind:'cloud', action}`); the page names servers
   by id and never sees a token. */
import { memo, useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { askConfirm, askName, toast } from '../kit';
import { hasHost, post } from '../lib/host';
import { Icon } from '../lib/icons';
import { changed, store, useStore } from '../lib/store';
import { homeTop } from './homePage';

export interface CloudServerView { id: string; name: string; origin: string; builtIn: boolean; signedIn: boolean }
export interface CloudAccount { name: string; email: string; twoFactor: boolean; teams: { id: string; name: string; role: string }[] }
type Form = { server: string; mode: 'signIn' | 'signUp' } | null;
interface Device { server: string; userCode: string; verificationUri: string; interval: number }

export const cloudState = store({
  servers: null as CloudServerView[] | null,
  /** False where the system has no protected storage (Linux without a keyring): sign-ins last until OpenPixel quits. */
  tokensKept: true,
  accounts: {} as Record<string, CloudAccount | undefined>,
  form: null as Form,
  device: null as Device | null,
  /** Why the list could not be read (no app, the browser preview). */
  problem: '',
});

const cloud = (action: string, extra: Record<string, unknown> = {}): Promise<any> => post({ kind: 'cloud', action, ...extra });
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error: /, '');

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
    await loadCloudList();
  }
  changed(cloudState);
}

async function loadCloudList(): Promise<void> {
  try { cloudState.servers = (await cloud('servers')).servers; } catch { /* keeps the last list */ }
  changed(cloudState);
}

function setForm(form: Form): void { cloudState.form = form; changed(cloudState); }

/** Add server (the header button): the address, what the server says it is, then the person's yes. */
export async function addCloudServer(): Promise<void> {
  const url = await askName('Add a server', 'Continue', '', 'https://cloud.example.com');
  if (url == null) return;
  let look: { name: string; origin: string; known: boolean };
  try {
    look = await cloud('inspect', { url });
  } catch (e) {
    toast(message(e));
    return;
  }
  if (look.known) { toast(`${look.origin} is already in the list`); return; }
  const yes = await askConfirm(`Add “${look.name}”?`,
    `OpenPixel will sign in to and send your work to ${look.origin}. Only add a server you or your team trust.`, 'Add server');
  if (!yes) return;
  try {
    await cloud('add', { url: look.origin, confirmed: true });
    toast(`${look.name} added`);
  } catch (e) {
    toast(message(e));
  }
  await loadCloud();
}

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

async function startDevice(s: CloudServerView): Promise<void> {
  try {
    const r = await cloud('deviceStart', { server: s.id });
    cloudState.device = { server: s.id, userCode: r.userCode, verificationUri: r.verificationUri, interval: r.interval };
    cloudState.form = null;
    changed(cloudState);
    await cloud('openVerification', { server: s.id });
  } catch (e) {
    toast(message(e));
  }
}

/** While a code is shown: asks the app every few seconds whether it was approved in the browser. */
function useDevicePolling(device: Device | null): void {
  useEffect(() => {
    if (!device) return undefined;
    let stop = false;
    let timer = 0;
    const tick = async (wait: number) => {
      timer = window.setTimeout(async () => {
        if (stop) return;
        let r: { state: string; interval?: number; account?: CloudAccount };
        try {
          r = await cloud('devicePoll', { server: device.server });
        } catch (e) {
          toast(message(e));
          r = { state: 'expired' };
        }
        if (stop) return;
        if (r.state === 'pending') { void tick((r.interval ?? device.interval) * 1000); return; }
        cloudState.device = null;
        if (r.state === 'signedIn' && r.account) {
          cloudState.accounts = { ...cloudState.accounts, [device.server]: r.account };
          toast(`Signed in as ${r.account.email}`);
        } else if (r.state === 'denied') toast('Sign-in was denied in the browser');
        else toast('The code expired. Start again to get a new one.');
        changed(cloudState);
        await loadCloudList();
      }, wait);
    };
    void tick(device.interval * 1000);
    return () => { stop = true; clearTimeout(timer); };
  }, [device]);
}

function AuthForm({ s, mode }: { s: CloudServerView; mode: 'signIn' | 'signUp' }): ReactElement {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, [mode]);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    setNote('');
    try {
      const r = await cloud(mode, { server: s.id, ...data });
      if (r.twoFactor) {
        setNote('This account has two-step sign-in. Use “Sign in with the browser” instead.');
      } else if (r.verifyEmail) {
        setNote('Check your email for a link to confirm your address, then sign in.');
        cloudState.form = { server: s.id, mode: 'signIn' };
        changed(cloudState);
      } else if (r.signedIn) {
        cloudState.accounts = { ...cloudState.accounts, [s.id]: r.account };
        cloudState.form = null;
        toast(`Signed in as ${r.account.email}`);
        await loadCloud();
      }
    } catch (err) {
      setNote(message(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="cloud-form" onSubmit={submit} onKeyDown={(e) => e.stopPropagation()}>
      {mode === 'signUp' ? <input ref={first} className="field" name="name" placeholder="Your name" autoComplete="name" required maxLength={100} /> : null}
      <input ref={mode === 'signIn' ? first : undefined} className="field" name="email" type="email" placeholder="Email address" autoComplete="email" required maxLength={320} />
      <input className="field" name="password" type="password" placeholder={mode === 'signUp' ? 'Password (10 characters or more)' : 'Password'}
        autoComplete={mode === 'signUp' ? 'new-password' : 'current-password'} required minLength={mode === 'signUp' ? 10 : 1} maxLength={256} />
      {note ? <p className="cloud-note" role="status">{note}</p> : null}
      <div className="cloud-actions">
        <button type="submit" className="btn primary haptic" disabled={busy}>{mode === 'signIn' ? 'Sign in' : 'Create account'}</button>
        <button type="button" className="btn outline haptic" onClick={() => setForm(null)}>Cancel</button>
      </div>
    </form>
  );
}

function ServerCard({ s }: { s: CloudServerView }): ReactElement {
  const { accounts, form, device } = useStore(cloudState);
  const account = accounts[s.id];
  const showing = form && form.server === s.id ? form.mode : null;
  const code = device && device.server === s.id ? device : null;
  return (
    <section className="cloud-card" data-server={s.id} aria-label={`${s.name}, ${s.origin}`}>
      <div className="cloud-head">
        <Icon name="cloud" />
        <div className="cloud-title">
          <div className="t">{s.name}</div>
          <div className="s">{s.origin}</div>
        </div>
        {!s.builtIn ? <button type="button" className="btn small icon" title="Remove server" aria-label={`Remove ${s.name}`} onClick={() => { void removeServer(s); }}><Icon name="trash-2" /></button> : null}
      </div>
      {s.signedIn ? (
        <div className="cloud-body">
          <p>Signed in as <b>{account ? account.email : '…'}</b>{account && account.name ? ` (${account.name})` : ''}</p>
          {account && account.teams.length ? (
            <ul className="cloud-teams">{account.teams.map((t) => <li key={t.id}>{t.name} <span className="s">{t.role}</span></li>)}</ul>
          ) : account ? <p className="s">No teams yet.</p> : null}
          <div className="cloud-actions"><button type="button" className="btn outline haptic" onClick={() => { void signOut(s); }}>Sign out</button></div>
        </div>
      ) : code ? (
        <div className="cloud-body">
          <p>Confirm this code in the browser to sign in:</p>
          <p className="cloud-code" aria-live="polite">{code.userCode}</p>
          <p className="s">The page is at {code.verificationUri}. OpenPixel signs in as soon as you approve.</p>
          <div className="cloud-actions">
            <button type="button" className="btn outline haptic" onClick={() => { void cloud('openVerification', { server: s.id }); }}>Open the page again</button>
            <button type="button" className="btn outline haptic" onClick={() => { cloudState.device = null; changed(cloudState); }}>Cancel</button>
          </div>
        </div>
      ) : showing ? (
        <AuthForm s={s} mode={showing} />
      ) : (
        <div className="cloud-actions">
          <button type="button" className="btn primary haptic" onClick={() => setForm({ server: s.id, mode: 'signIn' })}>Sign in</button>
          <button type="button" className="btn outline haptic" onClick={() => setForm({ server: s.id, mode: 'signUp' })}>Create account</button>
          <button type="button" className="btn outline haptic" onClick={() => { void startDevice(s); }}>Sign in with the browser</button>
        </div>
      )}
    </section>
  );
}

/** #home-cloud-wrap: shown while Home ▸ Cloud is the page. Mounted by library/Home. */
export const CloudList = memo(function CloudList(): ReactElement {
  const { cloudView } = useStore(homeTop);
  const { servers, tokensKept, problem, device } = useStore(cloudState);
  useDevicePolling(device);
  return (
    <div id="home-cloud-wrap" hidden={!cloudView}>
      {problem ? <p className="cloud-note">{problem}</p> : null}
      {servers && !tokensKept ? <p className="cloud-note">This system has no protected storage for sign-ins, so you stay signed in until OpenPixel quits.</p> : null}
      {servers ? <div id="home-cloud" className="cloud-grid">{servers.map((s) => <ServerCard key={s.id} s={s} />)}</div> : null}
    </div>
  );
});
