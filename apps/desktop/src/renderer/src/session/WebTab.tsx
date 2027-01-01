import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { typedOutlasts } from './web-address';
import { ArrowLeft, ArrowRight, ExternalLink, Globe, RotateCw } from 'lucide-react';
import type { WebSurface } from '@agent-board/daemon/window-layout';
import { keptWebUrl, WEB_TAB_RULE, webTabLabel, webTabUrl } from '@agent-board/daemon/web-url';
import type { WebTabKey, WebTabState } from '../../../preload/api';
import { errorMessage } from '../../../shared/errors';
import { Button, ErrorText, IconButton, Input, Tag } from '../ui';
import { newWebTabs, type LocalServer } from './tabs';
import { useWebViewBounds } from './use-web-view';
import { FindBar } from '../find/FindBar';
import { pageFinder } from '../find/page-find';
import { useFindKey } from '../find/use-find';

/** What a web tab says when its page asks for a passkey: this app can't serve most, and a request it can't serve never answers. */
const PASSKEY_NOTICE = "This page is asking for a passkey. Web tabs can't use Touch ID, iCloud Keychain or a phone passkey; if nothing happens, sign in in your browser.";

/** How long a tab's page stays at a URL before the tab keeps it: a page rewriting its URL as it scrolls is kept once. */
const KEEP_URL_MS = 1000;

interface WebTabProps {
  web: WebSurface;
  /** Whether its pane shows it, and its window shows its body. */
  visible: boolean;
  /** The local dev servers a tab with no page yet offers, as links. */
  servers: LocalServer[];
  /** Whether its pane has the keyboard, and whether a window opening may give it away: a new tab's address takes it when both. */
  keyboard: boolean;
  autoFocus: boolean;
  /** Whether it is in an agent's screen, whose keys for its sides the page hands over. */
  sides: boolean;
  /** Its page went somewhere else: the URL its tab keeps (`keptWebUrl`), to reload at the next start. */
  onNavigate(url: string): void;
  /** Its page took the keyboard: its pane is the window's focused one. */
  onFocus(): void;
  /** One of the window's pane keys pressed in the page, for its pane; false for any other key. */
  onPaneKey(key: WebTabKey): boolean;
}

/**
 * A web tab: a page the main process draws in a locked-down web view of its own over the tab's area,
 * mainly an agent's dev server on localhost. An address row over it: back, forward, reload, its URL (edited and checked
 * with the rule its page is held to) and Open in browser. Opened, the page loads its URL afresh; taken away (the tab
 * closing, the window closing or going elsewhere) the page goes with it. A new tab has no page (`web.url` is empty):
 * its address is focused over a blank page that offers the local dev servers, and its view is made when a URL is first sent.
 */
export function WebTab({ web, visible, servers, keyboard, autoFocus, sides, onNavigate, onFocus, onPaneKey }: WebTabProps) {
  const host = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  /** The URL the tab's page is made at: what it was kept at, or the first one typed in a new tab, which has none until then. */
  const [opened, setOpened] = useState<string | undefined>(web.url === '' ? undefined : web.url);
  const [state, setState] = useState<WebTabState>({ url: web.url, title: '', canGoBack: false, canGoForward: false, loading: web.url !== '', focused: false });
  /** What the user typed in the address row, shown over the page's URL until Enter or Esc: kept as the row lets go of the keyboard. */
  const [typed, setTyped] = useState<string>();
  const [addressFocused, setAddressFocused] = useState(false);
  /** Whether the address row has the keyboard, for the page's state to read as it arrives. */
  const addressHeld = useRef(false);
  addressHeld.current = addressFocused;
  const [problem, setProblem] = useState<string>();
  /** The URL the page was last at, to tell a page gone elsewhere from one that only changed its title. */
  const lastUrl = useRef(web.url);
  const latest = useRef({ onNavigate, onFocus, onPaneKey });
  latest.current = { onNavigate, onFocus, onPaneKey };
  const drawn = useWebViewBounds(web.id, host, visible);
  const view = useRef<HTMLDivElement>(null);
  const finder = useMemo(() => pageFinder(web.id), [web.id]);
  const find = useFindKey(() => view.current, visible && opened !== undefined);

  useEffect(() => {
    if (opened === undefined) return;
    /** The URL the tab keeps, and where the page went that it hasn't kept yet, which it will once the page stays there. */
    let kept = keptWebUrl(web.url);
    lastUrl.current = opened;
    let toKeep: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const keep = () => {
      clearTimeout(timer);
      if (toKeep !== undefined) latest.current.onNavigate(toKeep);
      toKeep = undefined;
    };
    const close = window.agentBoard.webTabs.open(web.id, opened, {
        onState: (next) => {
          // What the page says now outdates what the address row last said: a block, or a page gone elsewhere.
          if (next.problem !== undefined || next.url !== lastUrl.current) setProblem(undefined);
          // A page gone elsewhere once the user has moved on from the address row (a link clicked in it) drops what was typed there.
          if (next.url !== lastUrl.current && !typedOutlasts({ rowFocused: addressHeld.current, pageFocused: next.focused, windowFocused: document.hasFocus() })) setTyped(undefined);
          lastUrl.current = next.url;
          setState(next);
          const at = keptWebUrl(next.url);
          if (at !== undefined && at !== kept) {
            kept = toKeep = at;
            clearTimeout(timer);
            timer = setTimeout(keep, KEEP_URL_MS);
          }
          if (next.focused) latest.current.onFocus();
        },
        // One of the window's own keys, pressed in the page: a pane key acts on its pane, any other (⌘[, ⌘I) as if pressed in the tab.
        onKey: (key) => {
          if (!latest.current.onPaneKey(key)) host.current?.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }));
        },
      },
      { private: web.private === true, sides },
    );
    return () => {
      close();
      keep();
    };
    // Opened once, at the URL it has then (or is first sent): later URLs are the page's own, kept for the next start.
  }, [web.id, opened]);

  const run = (action: () => Promise<void>) => {
    setProblem(undefined);
    action().catch((error: unknown) => setProblem(errorMessage(error)));
  };
  /** Back, Forward, Reload and Open in browser go by where the page is: what was typed and left in the address row goes. */
  const fromPage = (action: () => Promise<void>) => {
    setTyped(undefined);
    run(action);
  };
  /** Makes the tab's page at `url`, the first it has: the address row shows it at once, and nothing said of an earlier address stays. */
  const openAt = (url: string) => {
    setTyped(undefined);
    setProblem(undefined);
    setState((now) => ({ ...now, url, loading: true }));
    setOpened(url);
  };
  const go = (event: FormEvent) => {
    event.preventDefault();
    const url = webTabUrl(typed ?? state.url);
    if (url === undefined) {
      setProblem(WEB_TAB_RULE);
      return;
    }
    if (opened === undefined) {
      openAt(url);
      return;
    }
    setTyped(undefined);
    run(() => window.agentBoard.webTabs.load(web.id, url));
  };
  // While the address row is typed in, the main process keeps a page that takes the keyboard as it loads from taking it from the row.
  const typing = addressFocused && typed !== undefined;
  useEffect(() => {
    if (!typing) return;
    window.agentBoard.webTabs.typing(web.id, true);
    return () => window.agentBoard.webTabs.typing(web.id, false);
  }, [web.id, typing]);
  const blank = opened === undefined;
  // A new tab's address takes the keyboard while its pane has it: as it mounts only if the user just opened it (a window
  // opening restored or expanding doesn't ask for it), and whenever its pane is focused after.
  const mounting = useRef(true);
  useEffect(() => {
    const first = mounting.current;
    mounting.current = false;
    const justOpened = first && newWebTabs.delete(web.id);
    if (blank && keyboard && (!first || autoFocus || justOpened)) address.current?.focus();
  }, [blank, keyboard]);
  const shownProblem = problem ?? state.problem;
  return (
    <div className="web-view" data-page-theme="match" ref={view} data-testid="web-view" data-web-tab={web.id} aria-busy={state.loading}>
      <form className="web-head" onSubmit={go}>
        <IconButton icon={<ArrowLeft />} aria-label="Back" size="xs" disabled={!state.canGoBack} onClick={() => fromPage(() => window.agentBoard.webTabs.back(web.id))} />
        <IconButton icon={<ArrowRight />} aria-label="Forward" size="xs" disabled={!state.canGoForward} onClick={() => fromPage(() => window.agentBoard.webTabs.forward(web.id))} />
        <IconButton icon={<RotateCw />} aria-label="Reload" size="xs" disabled={blank} onClick={() => fromPage(() => window.agentBoard.webTabs.reload(web.id))} />
        {(web.private === true || state.private === true) && (
          <Tag data-testid="web-private" title="A private tab: no login or cookie outlasts it">
            Private
          </Tag>
        )}
        <Input
          size="sm"
          className="web-address"
          data-testid="web-address"
          aria-label="Address"
          placeholder={blank ? 'Type a URL, or pick a local server below' : undefined}
          ref={address}
          spellCheck={false}
          value={typed ?? state.url}
          onChange={(event) => setTyped(event.target.value)}
          onFocus={() => setAddressFocused(true)}
          onBlur={() => setAddressFocused(false)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            // Nothing typed in a new tab: the bar lets go of the keyboard.
            if (blank && !typed) {
              event.currentTarget.blur();
              return;
            }
            if (typed === undefined) return;
            event.stopPropagation();
            setTyped(undefined);
          }}
        />
        {/* Its name is its tooltip: a tooltip of the window's would be drawn under the page. */}
        <IconButton icon={<ExternalLink />} aria-label="Open in browser" size="xs" disabled={blank} onClick={() => fromPage(() => window.agentBoard.webTabs.openInBrowser(web.id))} />
      </form>
      {find.finding > 0 && <FindBar finder={finder} focusSignal={find.finding} onClose={find.close} />}
      {state.offered !== undefined && (
        <div className="web-offer" data-testid="web-offer" role="status">
          <span className="web-offer-text">
            The page asked to open <code>{state.offered}</code>
          </span>
          <Button size="xs" variant="primary" onClick={() => {
              const shown = state.offered;
              if (shown !== undefined) run(() => window.agentBoard.webTabs.openOffered(web.id, shown));
            }}>
            Open in browser
          </Button>
          <Button size="xs" variant="ghost" onClick={() => run(() => window.agentBoard.webTabs.dismissOffered(web.id))}>
            Dismiss
          </Button>
        </div>
      )}
      {state.passkey && (
        <div className="web-offer" data-testid="web-passkey" role="status">
          <span className="web-offer-text" title={PASSKEY_NOTICE}>{PASSKEY_NOTICE}</span>
          <Button size="xs" variant="primary" onClick={() => run(() => window.agentBoard.webTabs.openInBrowser(web.id).then(() => window.agentBoard.webTabs.dismissPasskey(web.id)))}>
            Open in your browser
          </Button>
          <Button size="xs" variant="ghost" onClick={() => run(() => window.agentBoard.webTabs.dismissPasskey(web.id))}>
            Dismiss
          </Button>
        </div>
      )}
      {shownProblem !== undefined && (
        <div className="web-problem" data-testid="web-problem">
          <ErrorText>{shownProblem}</ErrorText>
        </div>
      )}
      <div className="web-page" ref={host} data-testid="web-page" data-drawn={drawn || undefined}>
        {/* Under the page, seen only while it is hidden (something is over it, or dragged across it). */}
        {blank ? (
          <div className="web-blank" data-testid="web-blank">
            <Globe className="web-blank-globe" aria-hidden />
            <p className="web-blank-title">{servers.length === 0 ? 'No local servers running' : 'Running on this machine'}</p>
            {servers.length === 0 ? (
              <p className="web-blank-hint">Start a dev server in a shell and it is listed here, or type an address above.</p>
            ) : (
              <ul className="web-servers">
                {servers.map((server) => (
                  <li key={server.port}>
                    <button type="button" className="web-server" data-testid="web-server" onClick={() => openAt(server.url)}>
                      localhost:{server.port} <small>{server.shell}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="web-blank-rule">https anywhere · http on this machine only</p>
          </div>
        ) : (
          <span className="web-page-under" aria-hidden>
            <Globe />
            {state.title || webTabLabel(state.url)}
          </span>
        )}
      </div>
    </div>
  );
}
