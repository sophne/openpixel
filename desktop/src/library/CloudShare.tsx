/* Sharing in the app (Cloud phase 4): a file's Share dialog (#cloud-share: its link and the people who came by it)
   and a team's dialog (#cloud-team: its name, its plan on servers that sell them, members and roles, invitations,
   leaving or deleting it). Paying happens on Stripe's own pages, in the browser: the app only opens them. The server
   decides who may do what; these dialogs only offer what the person's role allows and show the server's answer when
   it says no. A share link's secret is shown once, right after it is made or reset: the server keeps only a
   fingerprint of it, so it can never show it again. */
import { memo, useEffect, type FormEvent, type ReactElement } from 'react';
import { closeModals, CopyButton, Modal, openModal, toast } from '../kit';
import { $ } from '../lib/dom';
import { post } from '../lib/host';
import { Icon } from '../lib/icons';
import { changed, store, useStore } from '../lib/store';
import { formatBytes } from './CloudPage';

type TeamRole = 'admin' | 'editor' | 'viewer';
type LinkRole = 'editor' | 'viewer';
interface Sharing {
  link: { role: LinkRole; createdAt: string } | null;
  guests: { userId: string; name: string; role: LinkRole; since: string }[];
  guestLinks: 'off' | 'accounts' | 'anyone';
}
interface Member { userId: string; name: string; role: TeamRole }
interface TeamInvite { id: string; email: string; role: TeamRole; inviter: string; expiresAt: string; link: string }
interface TeamPlan {
  status: string | null;
  active: boolean;
  seats: number;
  seatsUsed: number;
  minSeats: number;
  limitBytes: number;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
}

interface ShareView {
  server: string;
  doc: { id: string; name: string };
  sharing: Sharing | null;
  /** The link itself, only just after it was made or reset. */
  url: string;
  busy: boolean;
  note: string;
  onChanged?: () => void;
}
interface TeamView {
  server: string;
  team: { id: string; name: string; role: TeamRole };
  me: string;
  members: Member[] | null;
  invitations: TeamInvite[] | null;
  /** The link of the invitation just made, when the server didn't email it. */
  invited: { email: string; link: string; emailed: boolean } | null;
  /** Admins on a server with plans: the team's plan. Null: the server has none (or the person isn't an admin). */
  plan: TeamPlan | null;
  busy: boolean;
  note: string;
  onChanged?: () => void;
}

export const shareState = store({ share: null as ShareView | null, team: null as TeamView | null });

const cloud = (action: string, extra: Record<string, unknown> = {}): Promise<any> => post({ kind: 'cloud', action, ...extra });
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/^Error: /, '');
const ROLE_LABEL: Record<TeamRole, string> = { admin: 'Admin', editor: 'Editor', viewer: 'Viewer' };
const ROLE_HELP: Record<TeamRole, string> = {
  admin: 'Admins also invite people, change roles and manage the team.',
  editor: 'Editors add, change, share and move the team’s files.',
  viewer: 'Viewers open the team’s files and watch others edit.',
};

function setShare(patch: Partial<ShareView>): void {
  if (!shareState.share) return;
  shareState.share = { ...shareState.share, note: '', ...patch };
  changed(shareState);
}
function setTeam(patch: Partial<TeamView>): void {
  if (!shareState.team) return;
  shareState.team = { ...shareState.team, note: '', ...patch };
  changed(shareState);
}

/** Keys typed in the dialogs stay there (not the editor's shortcuts); Escape still closes. */
function fieldKeys(e: { key: string; stopPropagation(): void }): void {
  e.stopPropagation();
  if (e.key === 'Escape') closeModals();
}

// ---- Share -----------------------------------------------------------------------------------------------------

export async function openShareDialog(server: string, doc: { id: string; name: string }, onChanged?: () => void): Promise<void> {
  shareState.share = { server, doc, sharing: null, url: '', busy: true, note: '', onChanged };
  changed(shareState);
  openModal('#cloud-share');
  try {
    setShare({ sharing: await cloud('sharing', { server, doc: doc.id }), busy: false });
  } catch (e) {
    setShare({ busy: false, note: message(e) });
  }
}

/** One change to the file's sharing, then its state again from the server. */
async function shareCall(action: string, extra: Record<string, unknown> = {}): Promise<void> {
  const s = shareState.share;
  if (!s || s.busy) return;
  setShare({ busy: true });
  try {
    const r = await cloud(action, { server: s.server, doc: s.doc.id, ...extra });
    const url = r && typeof r === 'object' && typeof r.url === 'string' ? r.url : action === 'linkSet' ? s.url : '';
    const sharing = await cloud('sharing', { server: s.server, doc: s.doc.id });
    setShare({ sharing, url, busy: false });
    s.onChanged?.();
  } catch (e) {
    setShare({ busy: false, note: message(e) });
  }
}

function setLink(value: string): void {
  if (value === 'off') void shareCall('linkRemove');
  else void shareCall('linkSet', { role: value });
}

const ShareBody = ({ s }: { s: ShareView }): ReactElement => {
  const sh = s.sharing;
  const value = sh?.link ? sh.link.role : 'off';
  const off = sh?.guestLinks === 'off';
  return (
    <>
      <section className="cs-sec" aria-labelledby="cs-link-title">
        <div className="cs-row">
          <span className="cd-choice-icon"><Icon name="link" size={18} /></span>
          <div className="cs-grow">
            <div className="t" id="cs-link-title">Anyone with the link</div>
            <div className="s">{off ? 'Share links are switched off on this server.'
              : sh?.guestLinks === 'anyone' ? 'Signed in, they can view or edit as set here. Without an account, people can only look at the last saved version.'
              : 'People open it with an account on this server, then find it under Shared with you.'}</div>
          </div>
          <select className="field cs-select" id="cs-link-role" aria-label="Link access" value={value} disabled={!sh || s.busy || (off && !sh.link)}
            onChange={(e) => setLink(e.currentTarget.value)}>
            <option value="off">Off</option>
            <option value="viewer">Can view</option>
            <option value="editor">Can edit</option>
          </select>
        </div>
        {s.url ? (
          <div className="cs-url">
            <input className="field" id="cs-url" readOnly value={s.url} aria-label="Share link" onFocus={(e) => e.currentTarget.select()} />
            <CopyButton className="btn small" text={s.url} />
            <p className="cd-fine">Copy the link now: the server keeps only a fingerprint of it and can’t show it again.</p>
          </div>
        ) : sh?.link ? (
          <p className="cd-fine">The link was made earlier and can’t be shown again. Reset it for a new one; the old one stops working.</p>
        ) : null}
        {sh?.link ? (
          <div className="cs-actions">
            <button type="button" className="btn small outline" id="cs-reset" disabled={s.busy} onClick={() => { void shareCall('linkReset'); }}>
              <Icon name="refresh-cw" />Reset link
            </button>
            <span className="cd-fine">Reset or switch off: everyone who joined by the link loses access at once.</span>
          </div>
        ) : null}
      </section>
      {sh && sh.guests.length ? (
        <section className="cs-sec" aria-label="People with access by link">
          <div className="cs-sub">People who joined by the link</div>
          <ul className="cs-list">
            {sh.guests.map((g) => (
              <li key={g.userId} className="cs-row" data-guest={g.userId}>
                <span className="cs-grow ellipsis">{g.name}</span>
                <select className="field cs-select" aria-label={`Access for ${g.name}`} value={g.role} disabled={s.busy}
                  onChange={(e) => { void shareCall('guestRole', { user: g.userId, role: e.currentTarget.value }); }}>
                  <option value="viewer">Can view</option>
                  <option value="editor">Can edit</option>
                </select>
                <button type="button" className="btn small icon" title="Remove" aria-label={`Remove ${g.name}`} disabled={s.busy}
                  onClick={() => { void shareCall('guestRemove', { user: g.userId }); }}><Icon name="x" /></button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
};

// ---- Team ------------------------------------------------------------------------------------------------------

export async function openTeamDialog(server: string, team: { id: string; name: string; role: string }, me: string, onChanged?: () => void): Promise<void> {
  const role = (['admin', 'editor', 'viewer'].includes(team.role) ? team.role : 'viewer') as TeamRole;
  shareState.team = { server, team: { id: team.id, name: team.name, role }, me, members: null, invitations: null, invited: null, plan: null, busy: false, note: '', onChanged };
  changed(shareState);
  openModal('#cloud-team');
  await reloadTeam();
}

async function reloadTeam(): Promise<void> {
  const t = shareState.team;
  if (!t) return;
  try {
    const admin = t.team.role === 'admin';
    const [members, invitations, plan] = await Promise.all([
      cloud('members', { server: t.server, team: t.team.id }),
      admin ? cloud('teamInvitations', { server: t.server, team: t.team.id }) : Promise.resolve({ invitations: [] }),
      // A server without plans has no such route: no Plan section.
      admin ? cloud('plan', { server: t.server, team: t.team.id }).catch(() => null) : Promise.resolve(null),
    ]);
    const mine = (members.members as Member[]).find((m) => m.userId === t.me);
    setTeam({ members: members.members, invitations: invitations.invitations, plan, ...(mine ? { team: { ...t.team, role: mine.role } } : {}) });
  } catch (e) {
    setTeam({ note: message(e) });
  }
}

async function teamCall(action: string, extra: Record<string, unknown>, after: 'reload' | 'close' = 'reload'): Promise<unknown> {
  const t = shareState.team;
  if (!t || t.busy) return undefined;
  setTeam({ busy: true });
  try {
    const r = await cloud(action, { server: t.server, team: t.team.id, ...extra });
    setTeam({ busy: false });
    t.onChanged?.();
    if (after === 'close') closeModals();
    else await reloadTeam();
    return r ?? true;
  } catch (e) {
    setTeam({ busy: false, note: message(e) });
    return undefined;
  }
}

async function invite(e: FormEvent<HTMLFormElement>): Promise<void> {
  e.preventDefault();
  const form = e.currentTarget;
  const data = new FormData(form);
  const email = String(data.get('email') ?? '').trim();
  const r = (await teamCall('invite', { email, role: String(data.get('role') ?? 'editor') })) as TeamInvite & { emailed: boolean } | undefined;
  if (!r) return;
  form.reset();
  setTeam({ invited: { email: r.email, link: r.link, emailed: r.emailed } });
  if (r.emailed) toast(`Invitation sent to ${r.email}.`);
}

async function rename(e: FormEvent<HTMLFormElement>): Promise<void> {
  e.preventDefault();
  const t = shareState.team;
  const name = String(new FormData(e.currentTarget).get('name') ?? '').trim();
  if (!t || !name || name === t.team.name) return;
  const r = (await teamCall('teamRename', { name })) as { name: string } | undefined;
  if (r && shareState.team) setTeam({ team: { ...shareState.team.team, name: r.name } });
}

async function openStripe(action: 'planCheckout' | 'planPortal'): Promise<void> {
  if ((await teamCall(action, {})) !== undefined) toast(action === 'planCheckout' ? 'Finish in your browser, then come back here.' : 'Billing opened in your browser.');
}

async function changeSeats(e: FormEvent<HTMLFormElement>): Promise<void> {
  e.preventDefault();
  const seats = Number(new FormData(e.currentTarget).get('seats'));
  if (!Number.isInteger(seats) || seats === shareState.team?.plan?.seats) return;
  if ((await teamCall('planSeats', { seats })) !== undefined) toast(`The plan has ${seats} seats now. Stripe prorates the change.`);
}

const day = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString() : '');

/** The team's plan, for its admins, on a server that sells them. */
const PlanSection = ({ t, plan }: { t: TeamView; plan: TeamPlan }): ReactElement => {
  const least = Math.max(plan.minSeats, plan.seatsUsed);
  const ended = !plan.active && plan.status !== null;
  return (
    <section className="cs-sec" aria-labelledby="ct-plan-title" id="ct-plan">
      <div className="cs-sub" id="ct-plan-title">Plan</div>
      {plan.active ? (
        <>
          <div className="cs-row">
            <span className="cd-choice-icon"><Icon name="users" size={18} /></span>
            <div className="cs-grow">
              <div className="t">{plan.seatsUsed} of {plan.seats} seats used</div>
              <div className="s">
                Editors and admins take a seat; viewers and people a file is shared with don’t. {formatBytes(plan.limitBytes)} of storage.
                {plan.currentPeriodEnd ? ` ${plan.cancelAtPeriodEnd ? 'Ends' : 'Renews'} on ${day(plan.currentPeriodEnd)}.` : ''}
              </div>
            </div>
          </div>
          {plan.status === 'past_due' ? <p className="cd-note" role="alert">The last payment didn’t go through. Stripe tries again for a while: update the payment method in Manage billing.</p> : null}
          <form className="cs-row" onSubmit={(e) => { void changeSeats(e); }} onKeyDown={fieldKeys}>
            <label className="cs-grow s" htmlFor="ct-seats">Seats (at least {least})</label>
            <input className="field cs-seats" type="number" name="seats" id="ct-seats" min={least} max={100000} step={1} defaultValue={plan.seats} key={plan.seats} required />
            <button type="submit" className="btn small outline" disabled={t.busy}>Change seats</button>
            <button type="button" className="btn small ghost" disabled={t.busy} onClick={() => { void openStripe('planPortal'); }}><Icon name="external-link" />Manage billing…</button>
          </form>
        </>
      ) : (
        <>
          <p className="cd-fine">
            {ended ? 'The team’s plan has ended: its files are read-only and live editing is off. Nothing has been deleted.' : 'Invitations, share links and live editing need a plan.'}
            {` One seat for each editor and admin, at least ${plan.minSeats}; viewers are free. You see the price, and tax, before you pay.`}
          </p>
          <div className="cs-row">
            <button type="button" className="btn small primary haptic" id="ct-plan-buy" disabled={t.busy} onClick={() => { void openStripe('planCheckout'); }}><Icon name="external-link" />Choose a plan…</button>
            {plan.status !== null ? <button type="button" className="btn small ghost" disabled={t.busy} onClick={() => { void openStripe('planPortal'); }}>Billing history…</button> : null}
            <button type="button" className="btn small ghost" disabled={t.busy} title="After paying, look again" onClick={() => { void reloadTeam(); }}>Check again</button>
          </div>
        </>
      )}
    </section>
  );
};

const TeamBody = ({ t }: { t: TeamView }): ReactElement => {
  const admin = t.team.role === 'admin';
  const admins = (t.members ?? []).filter((m) => m.role === 'admin').length;
  return (
    <>
      {admin ? (
        <form className="cs-sec" onSubmit={(e) => { void rename(e); }} onKeyDown={fieldKeys}>
          <label className="cs-sub" htmlFor="ct-name">Team name</label>
          <div className="cs-row">
            <input className="field cs-grow" name="name" id="ct-name" defaultValue={t.team.name} required maxLength={100} key={t.team.name} />
            <button type="submit" className="btn small outline" disabled={t.busy}>Rename</button>
          </div>
        </form>
      ) : null}
      {admin && t.plan ? <PlanSection t={t} plan={t.plan} /> : null}
      <section className="cs-sec" aria-labelledby="ct-members-title">
        <div className="cs-sub" id="ct-members-title">Members</div>
        {t.members === null ? <p className="cd-fine">Loading…</p> : (
          <ul className="cs-list">
            {t.members.map((m) => (
              <li key={m.userId} className="cs-row" data-member={m.userId}>
                <span className="cs-grow ellipsis">{m.name}{m.userId === t.me ? <span className="s"> (you)</span> : null}</span>
                {admin ? (
                  <select className="field cs-select" aria-label={`Role of ${m.name}`} value={m.role} disabled={t.busy || (m.role === 'admin' && admins === 1)}
                    title={m.role === 'admin' && admins === 1 ? 'A team keeps at least one admin. Make someone else an admin first.' : ROLE_HELP[m.role]}
                    onChange={(e) => { void teamCall('memberRole', { user: m.userId, role: e.currentTarget.value }); }}>
                    {(['admin', 'editor', 'viewer'] as const).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                ) : <span className="s">{ROLE_LABEL[m.role]}</span>}
                {admin && m.userId !== t.me ? (
                  <button type="button" className="btn small icon" title="Remove from the team" aria-label={`Remove ${m.name}`} disabled={t.busy}
                    onClick={() => { void teamCall('memberRemove', { user: m.userId }); }}><Icon name="x" /></button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {admin ? (
        <section className="cs-sec" aria-labelledby="ct-invite-title">
          <div className="cs-sub" id="ct-invite-title">Invite someone</div>
          <form className="cs-row" onSubmit={(e) => { void invite(e); }} onKeyDown={fieldKeys}>
            <input className="field cs-grow" name="email" id="ct-email" type="email" required maxLength={320} placeholder="name@example.com" aria-label="Email address" autoComplete="off" spellCheck={false} />
            <select className="field cs-select" name="role" defaultValue="editor" aria-label="Role">
              {(['editor', 'viewer', 'admin'] as const).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
            <button type="submit" className="btn small primary" disabled={t.busy}><Icon name="user-plus" />Invite</button>
          </form>
          {t.invited && !t.invited.emailed ? (
            <div className="cs-url">
              <input className="field" readOnly value={t.invited.link} aria-label="Invitation link" onFocus={(e) => e.currentTarget.select()} />
              <CopyButton className="btn small" text={t.invited.link} />
              <p className="cd-fine">This server doesn’t send email: send this link to {t.invited.email} yourself. It works for 7 days, for that address only.</p>
            </div>
          ) : null}
          {t.invitations && t.invitations.length ? (
            <ul className="cs-list">
              {t.invitations.map((i) => (
                <li key={i.id} className="cs-row" data-invitation={i.id}>
                  <span className="cs-grow ellipsis">{i.email} <span className="s">· {ROLE_LABEL[i.role]} · until {new Date(i.expiresAt).toLocaleDateString()}</span></span>
                  <CopyButton className="btn small" text={i.link} title="Copy the invitation link" />
                  <button type="button" className="btn small icon" title="Withdraw" aria-label={`Withdraw the invitation to ${i.email}`} disabled={t.busy}
                    onClick={() => { void teamCall('inviteCancel', { invitation: i.id }); }}><Icon name="x" /></button>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </>
  );
};

async function leaveTeam(): Promise<void> {
  const t = shareState.team;
  if (!t) return;
  if ((await teamCall('teamLeave', {}, 'close')) !== undefined) toast(`You left ${t.team.name}.`);
}

async function deleteTeam(): Promise<void> {
  const t = shareState.team;
  if (!t) return;
  if ((await teamCall('teamDelete', {}, 'close')) !== undefined) toast(`${t.team.name} was deleted.`);
}

// ---- Mounted once by App -----------------------------------------------------------------------------------------

/** Forgets a dialog's state once its modal closes (×, Escape, the backdrop). */
function useForgetOnClose(sel: string, key: 'share' | 'team'): void {
  useEffect(() => {
    const bg = $(sel);
    const o = new MutationObserver(() => {
      if (!bg.classList.contains('open') && shareState[key]) {
        shareState[key] = null;
        changed(shareState);
      }
    });
    o.observe(bg, { attributes: true, attributeFilter: ['class'] });
    return () => o.disconnect();
  }, [sel, key]);
}

const Head = ({ id, title, sub }: { id: string; title: string; sub?: string }): ReactElement => (
  <header className="cd-head">
    <div><h2 id={id}>{title}</h2>{sub ? <p className="cd-sub">{sub}</p> : null}</div>
    <button type="button" className="cd-close" aria-label="Close" data-close=""><Icon name="x" size={18} /></button>
  </header>
);

export const CloudShareDialogs = memo(function CloudShareDialogs(): ReactElement {
  const { share: s, team: t } = useStore(shareState);
  useForgetOnClose('#cloud-share', 'share');
  useForgetOnClose('#cloud-team', 'team');
  const admin = t?.team.role === 'admin';
  return (
    <>
      <Modal id="cloud-share" className="cloud-dialog cloud-share" labelledBy="cloud-share-title" width={500}>
        {s ? (
          <>
            <Head id="cloud-share-title" title={`Share “${s.doc.name}”`} sub="Team members see the file already. A link brings in others." />
            <div className="cd-wrap" onKeyDown={fieldKeys}>
              <div className="cd-body">
                {s.sharing ? <ShareBody s={s} /> : <p className="cd-fine">{s.busy ? 'Loading…' : ''}</p>}
                {s.note ? <p className="cd-note" role="alert">{s.note}</p> : null}
              </div>
              <footer className="cd-foot"><button type="button" className="btn primary" data-close="">Done</button></footer>
            </div>
          </>
        ) : null}
      </Modal>
      <Modal id="cloud-team" className="cloud-dialog cloud-team" labelledBy="cloud-team-title" width={540}>
        {t ? (
          <>
            <Head id="cloud-team-title" title={t.team.name} sub={`You are ${t.team.role === 'admin' ? 'an admin' : `${t.team.role === 'editor' ? 'an editor' : 'a viewer'}`} here. ${ROLE_HELP[t.team.role]}`} />
            <div className="cd-wrap" onKeyDown={fieldKeys}>
              <div className="cd-body">
                <TeamBody t={t} />
                {t.note ? <p className="cd-note" role="alert">{t.note}</p> : null}
              </div>
              <footer className="cd-foot">
                {admin ? (
                  <button type="button" className="btn link cd-alt danger" id="ct-delete" disabled={t.busy}
                    title="Only a team without files (the trash counts too) can be deleted."
                    onClick={() => { void deleteTeam(); }}>Delete team</button>
                ) : null}
                <button type="button" className="btn ghost" id="ct-leave" disabled={t.busy} onClick={() => { void leaveTeam(); }}><Icon name="log-out" />Leave team</button>
                <button type="button" className="btn primary" data-close="">Done</button>
              </footer>
            </div>
          </>
        ) : null}
      </Modal>
    </>
  );
});
