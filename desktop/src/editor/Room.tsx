/* The live room in the editor (state and drawing math in presence.ts): the avatars in the top bar's left, Share in its
   right, the others' cursors over the canvas, the "Following …" chip, and the dots in the layer, frame and sheet
   lists. Everything here is empty when the active tab has no room. */
import type { CSSProperties, ReactElement } from 'react';
import { pressableProps } from '../kit';
import { toast } from '../kit/toast';
import { actions } from '../app/actions';
import { Icon } from '../lib/icons';
import { useStore } from '../lib/store';
import { sv } from './core';
import { doing, flashes, follow, followed, initials, peerMarks, peersOn, roomView, stopFollowing, type Peer } from './presence';

const STATUS: Record<string, string> = {
  connecting: 'Joining…',
  offline: 'Offline · reconnecting',
};

function Avatar({ p, on }: { p: Peer; on: boolean }): ReactElement {
  const label = `${p.name}: ${doing(p)}. ${on ? 'Stop following' : 'Follow'}`;
  return (
    <div className={'avatar' + (on ? ' on' : '')} data-peer={p.peer} style={{ '--peer': p.color } as CSSProperties} title={`${p.name}\n${doing(p)}\nClick to ${on ? 'stop following' : 'follow'}`}
      {...pressableProps(label)} onClick={() => follow(p.peer)}>
      {initials(p.name)}
      {p.state?.agent ? <span className="avatar-agent" aria-hidden="true"><Icon name="sparkles" size={10} /></span> : null}
    </div>
  );
}

/** #top .left: who else has this file open, and how the room is doing. */
export function RoomAvatars(): ReactElement | null {
  const v = useStore(roomView);
  if (!v.status || v.status === 'closed') return null;
  const shown = v.peers.slice(0, 5);
  return (
    <div id="room-avatars" data-status={v.status}>
      {shown.map((p) => <Avatar key={p.peer} p={p} on={v.following === p.peer} />)}
      {v.peers.length > shown.length ? <div className="avatar more" title={v.peers.slice(5).map((p) => p.name).join('\n')}>+{v.peers.length - shown.length}</div> : null}
      {STATUS[v.status] ? <span className="room-status">{STATUS[v.status]}</span> : null}
      {v.permission === 'view' && v.status === 'live' ? <span className="room-status view">Can view</span> : null}
    </div>
  );
}

/** #top .right: Share. A file from the Cloud is shared with its place (a team, or only you); anything else goes to the
    Cloud first. */
export function ShareButton(): ReactElement {
  const v = useStore(roomView);
  const live = !!v.status && v.status !== 'closed';
  const onClick = () => {
    if (live) {
      const n = v.peers.length;
      toast(n === 0
        ? 'Everyone who can open this file in the Cloud edits it with you live. Invite people to its team to share it.'
        : `${n === 1 ? '1 other person is' : `${n} other people are`} here. Click an avatar to follow them.`);
      return;
    }
    void actions.showHome('cloud');
    toast('Pick a place in the Cloud and choose Save here: everyone there can then open it and edit it with you.');
  };
  return (
    <button className="btn outline haptic" id="share-btn" title={live ? 'Shared live through the Cloud' : 'Share through the Cloud'} onClick={onClick}>
      <Icon name="cloud" />
      <span className="lbl">Share</span>
    </button>
  );
}

/** Over the canvas: the others' pointers (an outline in their colour and their name) where this view shows them. */
export function PeerLayer(): ReactElement {
  const m = useStore(peerMarks);
  const f = useStore(flashes);
  return (
    <div id="peers" aria-hidden="true">
      {f.list.map((x) => (
        <div key={`f${x.id}`} className="peer-flash" style={{ '--peer': x.color, left: sv.panX + x.col * sv.zoom, top: sv.panY + x.row * sv.zoom, width: x.cols * sv.zoom, height: x.rows * sv.zoom } as CSSProperties}></div>
      ))}
      {m.list.map((p) => (
        <div key={p.peer} className="peer" data-peer={p.peer} style={{ '--peer': p.color } as CSSProperties}>
          {p.selection ? <div className="peer-sel" style={{ left: p.selection.x, top: p.selection.y, width: p.selection.w, height: p.selection.h }}></div> : null}
          {p.box ? <div className="peer-box" style={{ left: p.box.x, top: p.box.y, width: p.box.w, height: p.box.h }}></div> : null}
          {p.tag ? <div className="peer-tag" style={{ left: p.tag.x, top: p.tag.y }}>{p.agent ? `${p.name} · ${p.agent}` : p.name}</div> : null}
        </div>
      ))}
    </div>
  );
}

/** "Following Ana · Stop", and the frame around the canvas in her colour. */
export function FollowChip(): ReactElement | null {
  useStore(roomView);
  const p = followed();
  if (!p) return null;
  return (
    <>
      <div id="follow-frame" style={{ '--peer': p.color } as CSSProperties} aria-hidden="true"></div>
      <div id="follow-chip" className="chip-float" style={{ '--peer': p.color } as CSSProperties}>
        <span>Following {p.name}</span>
        <button type="button" className="link" onClick={() => stopFollowing()}>Stop</button>
      </div>
    </>
  );
}

/** Small dots for who else is on a layer, frame or sheet. */
export function PeerDots({ kind, index }: { kind: 'layer' | 'frame' | 'sheet'; index: number }): ReactElement | null {
  useStore(roomView);
  const here = peersOn(kind, index);
  if (!here.length) return null;
  return (
    <span className="peer-dots" title={here.map((p) => p.name).join(', ')} {...pressableProps(`${here.map((p) => p.name).join(', ')} ${here.length === 1 ? 'is' : 'are'} here`)}>
      {here.slice(0, 3).map((p) => <i key={p.peer} style={{ background: p.color }}></i>)}
    </span>
  );
}
