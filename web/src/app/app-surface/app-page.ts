import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  type ElementRef,
  inject,
  Injector,
  input,
  type OnDestroy,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import type { Box, Mark, MarkupKey, OverlayComponent, OverlaySelection, ToOverlay, Tool } from '../../overlay/overlay';
import { Api, type AppShow, type AppView, type MarkupSend } from '../api';
import { ContextMenu, MenuTrigger, type MenuEntry } from '../context-menu';
import { Icon } from '../icon';
import { Layout } from '../layout';
import { Live } from '../live';
import { Shows } from '../map/shows';
import { ProjectBranches } from '../workbench/branches';
import { DockedChat, type DockIntro } from '../workbench/docked-chat';
import { DockTabBody, Workbench, type DockTab } from '../workbench/frame';
import { Sight } from '../workbench/sight';
import { SideChats } from '../side-chats';
import { Workspace } from '../workspace';
import { Beside } from './beside';
import { base64, canCapture, capture } from './capture';
import { AppElement } from './element';
import { AppLog } from './log';
import { briefMark, Markup, screenshotBase64, TOOLS } from './marks';
import { MarksList } from './marks-list';
import { Pill } from './pill';
import { Properties } from './properties';
import { byRecipient, FIRST_NEW, isNew, recipientOf, recipients } from './recipients';
import { Together } from './together';
import {
  aboutElement,
  buildOption,
  commentOn,
  elementName,
  fullKey,
  inProject,
  commandsToConfirm,
  isRunning,
  LETTERS,
  mapShowOf,
  pillState,
  type Pointing,
  type Reaction,
  reactTo,
  readOverlayMessage,
  serverState,
  shownServer,
  showWhat,
  slotOrigin,
} from './model';

function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
}

/** What the workflow's chat is asked when its project has no launch file. */
export const WRITE_LAUNCH =
  'Write a `.claude/launch.json` for this project, so schematic can run its app on the workbench (app_show says how), and show me the app.';

/**
 * A workflow's running app, as its view on the workbench: run from the workflow's own worktree by the hub and shown on
 * a port of its own, with the workflow's chat docked beside it. Alt+click selects an element for Claude, and A
 * asks about it; Claude opens pages, outlines elements and offers CSS options to try here.
 *
 * Without a workflow it is the project's own app, which runs the changes of the workflows the person puts in it
 * together, their chats beside it (`beside.ts`): a mark goes to one of them, or to a new one, and what one shows takes
 * the page only while its chat is the one open.
 */
@Component({
  selector: 'app-app-page',
  imports: [NgTemplateOutlet, Icon, Workbench, Pill, DockTabBody, DockedChat, Beside, AppElement, AppLog, MarksList, Properties, MenuTrigger],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onKey($event)', '(window:message)': 'onMessage($event)' },
  template: `
    <app-workbench surface="app" surfaceLabel="App" surfaceIcon="monitor" initial="chat" [full]="full()" [projectId]="projectId()" [chatId]="chatId()" [tabs]="tabs()" [back]="['/p', projectId()]">
      <ng-container ngProjectAs="[surfaceBar]">
        @if (full() ? null : view(); as v) {
          @if (layout.wide() && v.together?.remote) {
            <button
              type="button"
              class="on-branch"
              aria-haspopup="dialog"
              [attr.aria-busy]="moving() !== null"
              [attr.aria-label]="'The app is on ' + branchName() + '. Choose another branch'"
              title="The branch the app is on: the workflows that build on it can be in it"
              (click)="pickBranch()"
            >
              @if (moving() !== null) {
                <span class="spin" aria-hidden="true"></span>
              } @else {
                <app-icon name="branch" [size]="12" />
              }
              <span class="ellipsis">{{ branchName() }}</span>
              <app-icon name="chevron-down" [size]="12" />
            </button>
          }
          @if (layout.wide() && v.servers.length > 1 && v.run) {
            <select class="input server" [value]="v.run.shown" (change)="showServer($any($event.target).value)" aria-label="The server shown" title="The server shown">
              @for (name of v.servers; track name) {
                <option [value]="name">{{ name }}</option>
              }
            </select>
          }
          @if (origin()) {
            <form class="address" (submit)="$event.preventDefault(); go(address.value)">
              <input #address class="input" [value]="path()" aria-label="The page of the app" spellcheck="false" autocomplete="off" />
            </form>
            <button type="button" class="icon-btn" (click)="reload()" title="Reload the page" aria-label="Reload the page"><app-icon name="refresh" [size]="15" /></button>
            @if (layout.wide()) {
              <a class="icon-btn" [href]="origin() + path()" target="_blank" rel="noopener" title="Open the page in a tab of its own" aria-label="Open in a new tab"><app-icon name="open" [size]="15" /></a>
              <button type="button" class="icon-btn" (click)="setFull(true)" title="Full screen: the app takes the whole window, the chat and Mark up in a pill over it (⌥F)" aria-label="Full screen"><app-icon name="expand" [size]="15" /></button>
            }
            <ng-container [ngTemplateOutlet]="marking" />
          }
          <!-- With Mark up's tools in the row, Restart and Stop are in its ⋯, so the row stays one line. -->
          @if (layout.wide() && !markup.on()) {
            @if (running()) {
              <button type="button" class="btn small ghost" (click)="restart()" title="Restart the app's servers"><app-icon name="refresh" [size]="14" /> Restart</button>
              <button type="button" class="btn small ghost" (click)="stop()" title="Stop the app's servers"><app-icon name="stop" [size]="14" /> Stop</button>
            } @else if (v.servers.length) {
              <button type="button" class="btn small" (click)="start()" [title]="own() ? 'Run the app' : 'Run the app from the chat’s worktree'"><app-icon name="play" [size]="14" /> Start</button>
            }
          } @else if (v.servers.length || v.together?.remote) {
            <button
              #more
              type="button"
              class="icon-btn"
              [class.on]="contextMenu.isFrom(more)"
              (click)="openMore(more)"
              aria-label="More"
              aria-haspopup="menu"
              [attr.aria-expanded]="contextMenu.isFrom(more)"
            >
              <app-icon name="more" [size]="18" />
            </button>
          }
        }
      </ng-container>
      <div class="app-surface" #surface tabindex="-1">
        @if (own() && view()?.run && view()?.unconfirmed && !toConfirm()) {
          <div class="changed" role="status">
            <app-icon name="terminal" [size]="14" />
            <span>The launch file changed: the app still runs as it was started.</span>
            <button type="button" class="btn small" (click)="confirming.set(true)">See the commands</button>
          </div>
        }
        @if (!full()) {
          <ng-container [ngTemplateOutlet]="shownCard" />
        }
        @if (failure()) {
          <div class="state empty-state">
            <span class="glyph fault"><app-icon name="alert" [size]="20" /></span>
            <h2>The app could not be reached</h2>
            <p>{{ failure() }}</p>
          </div>
        } @else if (!view()) {
          <div class="state"><span class="spin" aria-hidden="true"></span> {{ own() ? 'Putting the app together…' : 'Looking for the app…' }}</div>
        } @else if (view()?.error) {
          <div class="state empty-state">
            <span class="glyph"><app-icon name="file" [size]="20" /></span>
            <h2>{{ apart() ? 'No app of the project’s own' : 'No way to run the app yet' }}</h2>
            <p>{{ view()?.error }}</p>
            @if (!apart()) {
              <button type="button" class="btn primary" (click)="askForLaunch()"><app-icon name="sparkle" [size]="14" /> Ask Claude to write it</button>
            }
          </div>
        } @else if (toConfirm()) {
          <div class="state empty-state">
            <span class="glyph"><app-icon name="terminal" [size]="20" /></span>
            <h2>{{ view()?.run ? 'The launch file changed' : 'New commands to start' }}</h2>
            <p>
              You have not started these in this project before. They run on this Mac as you, in {{ own() ? 'a worktree of the app’s own' : 'the workflow’s worktree' }}, after any
              install its folders need.
            </p>
            <pre class="tail commands">{{ commandText() }}</pre>
            <div class="confirm">
              @if (view()?.run) {
                <button type="button" class="btn" (click)="confirming.set(false)">Not now</button>
              }
              <button type="button" class="btn primary" (click)="confirm()"><app-icon name="play" [size]="14" /> {{ view()?.run ? 'Start these' : 'Start' }}</button>
            </div>
          </div>
        } @else if (server(); as s) {
          @if (s.state === 'running' && origin()) {
            <iframe
              #frame
              class="frame"
              title="The project's app"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
              (load)="greet()"
            ></iframe>
          } @else if (s.state === 'running') {
            <div class="state empty-state">
              <span class="glyph fault"><app-icon name="alert" [size]="20" /></span>
              <h2>No port free to show it on</h2>
              <p>Every port the hub shows apps on is taken by another chat's app. Stop one of them, then Restart this one.</p>
            </div>
          } @else {
            <div class="state">
              <p class="state-line" [class.fault]="s.state === 'exited' && s.code !== 0">
                @if (s.state !== 'exited') {
                  <span class="spin" aria-hidden="true"></span>
                }
                {{ s.name }}: {{ serverState(s) }}
              </p>
              @if (s.output.length) {
                <pre class="tail">{{ tail(s.output) }}</pre>
              }
              @if (s.state === 'exited') {
                <button type="button" class="btn" (click)="restart()"><app-icon name="refresh" [size]="14" /> Start again</button>
              }
            </div>
          }
        } @else {
          <div class="state empty-state">
            <span class="glyph"><app-icon name="monitor" [size]="20" /></span>
            <h2>The app is not running</h2>
            <p>{{ own() ? 'It runs the changes of the workflows you put in it, together.' : 'Its servers start in the workflow’s worktree.' }}</p>
            <button type="button" class="btn primary" (click)="start()"><app-icon name="play" [size]="14" /> Start</button>
          </div>
        }
        @if (full()) {
          <app-pill [projectId]="projectId()" [covered]="bench().coverRight()" [card]="cardOpen()">
            @if (pageAsked()) {
              <form class="address" (submit)="$event.preventDefault(); go(page.value); askPage(false)">
                <input #page class="input" [value]="path()" (keydown.escape)="askPage(false); $event.stopPropagation()" aria-label="The page of the app to go to" spellcheck="false" autocomplete="off" />
              </form>
              <button type="button" class="icon-btn" (click)="askPage(false)" title="Not now (Esc)" aria-label="Not now"><app-icon name="x" [size]="15" /></button>
            } @else {
              <button
                type="button"
                class="btn small ghost"
                [class.on]="dockTab() === 'chat'"
                [attr.aria-pressed]="dockTab() === 'chat'"
                (click)="bench().toggle('chat')"
                [title]="(pill()?.title ?? (own() ? 'The chats of the workflows in the app' : 'The workflow’s chat')) + ' (⌥])'"
              >
                @if (pill(); as state) {
                  <span class="dot" [class]="state.dot" aria-hidden="true"></span> {{ state.label }}
                } @else {
                  <app-icon name="chat" [size]="14" /> {{ own() ? 'Chats' : 'Chat' }}
                }
                @if (offers().size) {
                  <span class="count">{{ offers().size }}</span>
                }
              </button>
              @if (pointer()) {
                <button type="button" class="btn small ghost" [class.on]="cardOpen()" [attr.aria-expanded]="cardOpen()" (click)="toggleCard()" title="What Claude showed you here">
                  @if (cardUnseen()) {
                    <span class="unseen" aria-hidden="true"></span>
                  }
                  {{ options().length ? options().length + ' options' : 'Claude’s note' }}
                </button>
              }
              @if (origin()) {
                <ng-container [ngTemplateOutlet]="marking" />
              }
              <button
                #pillMore
                type="button"
                class="icon-btn"
                [class.on]="contextMenu.isFrom(pillMore)"
                (click)="openMore(pillMore)"
                title="The page, reload, and the app's servers"
                aria-label="More"
                aria-haspopup="menu"
                [attr.aria-expanded]="contextMenu.isFrom(pillMore)"
              >
                <app-icon name="more" [size]="16" />
              </button>
              <button type="button" class="icon-btn" (click)="setFull(false)" title="Leave full screen (⌥F)" aria-label="Leave full screen"><app-icon name="shrink" [size]="15" /></button>
            }
            <div pillCard>
              <ng-container [ngTemplateOutlet]="shownCard" />
            </div>
          </app-pill>
        }
      </div>
      <ng-template dockTab="chat" fill>
        @if (own()) {
          <app-beside [projectId]="projectId()" [selection]="selectionName()" [intro]="intro" [offers]="offers()" (ask)="askAbout()" (shown)="takeOffer($event)" (dismissed)="dropOffer($event)" />
        } @else {
          <app-docked-chat [projectId]="projectId()" [chatId]="chatId()" view="app" [selection]="selectionName()" [intro]="intro" (ask)="askAbout()" />
        }
      </ng-template>
      <ng-template dockTab="marks">
        <app-marks-list [markup]="markup" [touch]="!layout.desktop()" [canPicture]="canPicture" [recipients]="recipients()" [who]="who" (send)="sendMarks()" (choose)="chooseMark($event)" />
      </ng-template>
      <ng-template dockTab="element">
        @if (markup.on() && markup.picked().length) {
          <app-properties class="properties" [markup]="markup" [path]="path()" />
        }
        <app-app-element [selection]="selection()" [touch]="!layout.desktop()" (openFile)="openFile($event)" (onMap)="showOnMap($event)" (ask)="askAbout()" />
        @if (notice()) {
          <p class="notice">{{ notice() }}</p>
        }
      </ng-template>
      <ng-template dockTab="log">
        <app-app-log [run]="view()?.run ?? null" />
      </ng-template>
    </app-workbench>

    <!-- In the row over the app, or in full screen in the pill: pointing at the page and marking it up. -->
    <ng-template #marking>
      @if (!layout.desktop() && !markup.on()) {
        <button type="button" class="btn small" [class.on]="picking()" [attr.aria-pressed]="picking()" (click)="setPicking(!picking())" title="The next tap selects an element">Select</button>
      }
      <button
        type="button"
        class="btn small markup-toggle"
        [class.on]="markup.on()"
        [attr.aria-pressed]="markup.on()"
        (click)="setMarkup(!markup.on())"
        [title]="'Mark up the page: notes, moves, new text, drawings, sent to Claude in one message (' + markupHint() + ')'"
      >
        <app-icon name="markup" [size]="14" /> Mark up
        @if (layout.desktop()) {
          <kbd>{{ markupHint() }}</kbd>
        }
      </button>
      @if (markup.on()) {
        <div class="seg tools" role="radiogroup" aria-label="Mark up's tool">
          @for (t of tools; track t.tool) {
            <button
              type="button"
              role="radio"
              [class.on]="markup.tool() === t.tool"
              [attr.aria-checked]="markup.tool() === t.tool"
              (click)="setTool(t.tool)"
              [title]="t.title + (layout.desktop() ? ' (' + t.key + ')' : '')"
              [attr.aria-label]="t.label"
            >
              <app-icon [name]="toolIcons[t.tool]" [size]="14" />
            </button>
          }
        </div>
        @if (layout.wide()) {
          <button type="button" class="icon-btn" [disabled]="!markup.canUndo()" (click)="undo()" title="Undo (⌘Z)" aria-label="Undo"><app-icon name="undo" [size]="15" /></button>
          <button type="button" class="icon-btn" [disabled]="!markup.canRedo()" (click)="redo()" title="Redo (⇧⌘Z)" aria-label="Redo"><app-icon name="redo" [size]="15" /></button>
        }
      }
      @if (full() && markup.on() && markup.picked().length) {
        <button type="button" class="btn small" [class.on]="dockTab() === 'element'" [attr.aria-pressed]="dockTab() === 'element'" (click)="bench().toggle('element')" title="The properties of what is selected, to change here">
          Properties
        </button>
      }
      @if (markup.drafts().length) {
        <button type="button" class="btn small primary" [disabled]="markup.sending()" (click)="sendMarks()" [title]="(own() ? 'Send each mark to its workflow' : 'Send the marks to the workflow') + '’s chat as your message (⌘Enter)'">
          <app-icon name="send" [size]="13" /> Send {{ markup.drafts().length }}
        </button>
      }
    </ng-template>

    <!-- What Claude showed and its options: over the app, or in full screen at the pill. -->
    <ng-template #shownCard>
      @if (pointer(); as p) {
        <!-- Right-click (or its ⋯) to like it, dislike it or comment on it. -->
        <div class="pointer" role="status" [appMenu]="shownMenu()">
          <span class="pointer-mark" aria-hidden="true"><app-icon name="monitor" [size]="14" /></span>
          <div class="pointer-text">
            <span class="pointer-from">
              Claude showed you this{{ p.from ? ' in ' + p.from : '' }}{{ outlineMissing() ? ': the element is not on this page' : '' }}
              @if (reactionOf(null); as r) {
                · <span class="reacted" [class]="r"><app-icon [name]="r === 'like' ? 'thumbs-up' : 'thumbs-down'" [size]="12" [stroke]="2" /></span>
                {{ r === 'like' ? 'You liked it' : 'You disliked it' }}
              }
            </span>
            @if (p.note) {
              <span class="pointer-note">{{ p.note }}</span>
            }
            @if (p.what) {
              <span class="pointer-what">{{ p.what }}</span>
            }
            @if (unsent()) {
              <span class="pointer-fault">{{ unsent() }}</span>
            }
          </div>
          <button
            #react
            type="button"
            class="icon-btn"
            [class.on]="contextMenu.isFrom(react)"
            (click)="contextMenu.toggle(shownMenu(), react)"
            title="Like, dislike or comment"
            aria-label="Like, dislike or comment"
            aria-haspopup="menu"
            [attr.aria-expanded]="contextMenu.isFrom(react)"
          >
            <app-icon name="more" [size]="14" />
          </button>
          <button type="button" class="icon-btn" (click)="clearShown()" title="Clear what Claude showed" aria-label="Clear what Claude showed">
            <app-icon name="x" [size]="14" />
          </button>
        </div>
      }
      @if (options().length) {
        <div class="options" role="group" aria-label="Claude's options">
          <span class="options-label">Try</span>
          <div class="seg">
            @for (option of options(); track $index) {
              <button
                type="button"
                [class.on]="chosen() === $index"
                [attr.aria-pressed]="chosen() === $index"
                (click)="choose($index)"
                [title]="option.label"
                [appMenu]="optionMenus()[$index] ?? []"
              >
                {{ letters[$index] }} <span class="option-name">{{ option.label }}</span>
                @if (reactionOf($index); as r) {
                  <span class="reacted" [class]="r"><app-icon [name]="r === 'like' ? 'thumbs-up' : 'thumbs-down'" [size]="12" [stroke]="2" /></span>
                  <span class="sr">{{ r === 'like' ? ', you liked it' : ', you disliked it' }}</span>
                }
              </button>
            }
            <button type="button" [class.on]="chosen() === null" [attr.aria-pressed]="chosen() === null" (click)="choose(null)" title="The page as it is">Off</button>
          </div>
          <button type="button" class="btn small primary" [disabled]="chosen() === null" (click)="build()">Build this</button>
        </div>
      }
    </ng-template>
  `,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; }
    .crumbs { display: flex; align-items: center; gap: 6px; font-weight: 500; }
    .crumbs a { color: var(--muted); text-decoration: none; border-radius: var(--r-sm); }
    .crumbs a:hover { color: var(--text); }
    .crumbs app-icon { color: var(--faint); }
    .server { width: auto; max-width: 9rem; padding-block: 3px; }
    .address { flex: 1; min-width: 3rem; max-width: 26rem; }
    .address .input { width: 100%; padding-block: 3px; font-family: var(--mono, ui-monospace, monospace); font-size: var(--fs-sm); }
    .on-branch { flex: none; display: inline-flex; align-items: center; gap: 4px; max-width: 14rem; height: 26px; padding: 0 6px; border: 0; border-radius: var(--r-sm); background: none; color: var(--muted); font-size: var(--fs-sm); font-family: var(--mono); cursor: pointer; }
    .on-branch:hover { background: var(--surface-2); color: var(--text); }
    .on-branch:focus-visible { outline: none; box-shadow: 0 0 0 1px var(--accent); }
    .on-branch .spin { flex: none; width: 12px; height: 12px; border-radius: 50%; border: 2px solid color-mix(in srgb, currentColor 30%, transparent); border-top-color: currentColor; animation: spin 0.7s linear infinite; }
    .on-branch .ellipsis { font-size: var(--fs-xs); }
    .changed { display: flex; align-items: center; gap: var(--s2); flex: none; padding: 6px var(--s2) 6px var(--s3); border-bottom: 1px solid var(--border); background: var(--surface); color: var(--muted); font-size: var(--fs-sm); }
    .changed span { flex: 1; min-width: 0; }
    .btn.on { background: var(--surface-2); border-color: var(--accent); color: var(--text); }
    .app-surface { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; outline: none; }
    .frame { flex: 1; min-height: 0; width: 100%; border: 0; background: #fff; }
    .state { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--s3); padding: var(--s5); color: var(--muted); font-size: var(--fs-ui); }
    .state-line { display: flex; align-items: center; gap: var(--s2); margin: 0; color: var(--text); }
    .state-line.fault { color: var(--fault); }
    .glyph.fault { color: var(--fault); }
    .tail { align-self: stretch; max-width: 60rem; margin: 0 auto; max-height: 50vh; overflow: auto; padding: var(--s2); border: 1px solid var(--border); border-radius: var(--r-sm); background: var(--code-bg); color: var(--text); font-size: var(--fs-xs); white-space: pre-wrap; overflow-wrap: anywhere; }
    /* Whole, however long: a command is read before it runs, so none of it may be cut or scroll out of sight sideways. */
    .commands { align-self: center; width: 100%; max-width: 44rem; text-align: left; font-family: var(--mono, ui-monospace, monospace); }
    .confirm { display: flex; gap: var(--s2); }
    .pointer { display: flex; align-items: flex-start; gap: 10px; flex: none; padding: var(--s2) var(--s2) var(--s2) var(--s3); border-bottom: 1px solid var(--border); background: var(--surface); font-size: var(--fs-ui); line-height: 1.45; }
    .pointer-mark { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: var(--r-sm); background: var(--surface-2); border: 1px solid var(--border); color: var(--current); }
    .pointer-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
    .pointer-from { color: var(--muted); font-size: var(--fs-xs); }
    .pointer-note { color: var(--text); font-weight: 560; overflow-wrap: anywhere; }
    .pointer-what { color: var(--muted); font-size: var(--fs-sm); overflow-wrap: anywhere; }
    .pointer-fault { color: var(--fault); font-size: var(--fs-sm); }
    .pointer .icon-btn { flex: none; width: 26px; height: 26px; }
    .pointer .icon-btn.on { background: var(--surface-2); color: var(--text); }
    .reacted { display: inline-flex; vertical-align: -2px; }
    .reacted.like { color: var(--added); }
    .reacted.dislike { color: var(--removed); }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .options { display: flex; align-items: center; flex-wrap: wrap; gap: var(--s2); flex: none; padding: var(--s2) var(--s3); border-bottom: 1px solid var(--border); background: var(--surface); font-size: var(--fs-ui); }
    .options-label { color: var(--muted); font-size: var(--fs-sm); }
    .option-name { max-width: 12rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); }
    .seg button.on .option-name { color: inherit; }
    /* At the pill it is a card of its own: its edge ends it. */
    [pillCard] > :last-child { border-bottom: 0; }
    app-pill .address { width: 22rem; max-width: 60vw; }
    app-pill .icon-btn { width: 28px; height: 28px; }
    .unseen { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
    .notice { margin: 0 var(--s3) var(--s3); color: var(--muted); font-size: var(--fs-sm); }
    .markup-toggle kbd { margin-left: 2px; }
    .tools button { display: grid; place-items: center; padding-inline: 6px; }
    .properties { padding: var(--s3) var(--s3) 0; border-bottom: 1px solid var(--border); }
    .spin { width: 14px; height: 14px; border: 2px solid var(--border-strong); border-top-color: var(--accent); border-radius: 50%; animation: spin 0.8s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  `,
})
export class AppPage implements OnDestroy {
  readonly projectId = input.required<string>();
  /** The workflow whose app this is; null for the project's own, of several workflows together. */
  readonly chatId = input<string | null>(null);
  private readonly api = inject(Api);
  private readonly live = inject(Live);
  private readonly router = inject(Router);
  private readonly workspace = inject(Workspace);
  private readonly sides = inject(SideChats);
  private readonly shows = inject(Shows);
  private readonly sight = inject(Sight);
  private readonly injector = inject(Injector);
  protected readonly layout = inject(Layout);
  protected readonly contextMenu = inject(ContextMenu);
  protected readonly bench = viewChild.required(Workbench);
  private readonly dockedChat = viewChild(DockedChat);
  private readonly beside = viewChild(Beside);
  /** The chat docked beside the app, of the workflow or of the one open among several. */
  protected readonly docked = computed(() => this.beside()?.docked() ?? this.dockedChat());
  private readonly together = inject(Together);
  private readonly branches = inject(ProjectBranches);
  protected readonly own = computed(() => this.chatId() === null);
  /** The workflow whose chat is beside the app; null where the project's own has none in it. */
  private readonly talking = computed(() => this.chatId() ?? this.together.beside(this.projectId()));
  private readonly frame = viewChild<ElementRef<HTMLIFrameElement>>('frame');
  private readonly surface = viewChild<ElementRef<HTMLElement>>('surface');
  protected readonly letters = LETTERS;
  protected readonly serverState = serverState;
  /** Who a mark is for where it does not say: the workflow whose chat is open, else a new one. */
  private readonly usual = computed(() => this.talking() ?? FIRST_NEW);
  /** Mark up on the app: its tool, the person's marks, Claude's. */
  protected readonly markup = new Markup(() => (this.own() ? this.usual() : null));
  /** Who a mark can be for, on the project's own app. */
  protected readonly recipients = computed(() => (this.own() ? recipients(this.together.chats(this.projectId()), this.markup.drafts()) : []));
  protected readonly who = (mark: Mark): string => recipientOf(mark, this.recipients(), this.usual());
  protected readonly tools = TOOLS;
  protected readonly toolIcons: Record<Tool, 'pointer' | 'pin' | 'type' | 'pen' | 'arrow'> = { select: 'pointer', note: 'pin', text: 'type', pen: 'pen', arrow: 'arrow' };
  /** Whether this browser can take a picture of the page for a drawing (Chrome or Edge on a computer). */
  protected readonly canPicture = canCapture();
  /** Without a keyboard there is no Alt or A: Select, a tap, and Ask about it at the top of this tab. */
  protected readonly intro: DockIntro = {
    icon: 'monitor',
    title: 'Talk about the app',
    text: 'The workflow’s chat, beside the app: what Claude changes shows here as it changes it.',
    hint: this.layout.desktop()
      ? 'Alt+click an element to select it; Claude sees it, and A asks about it.'
      : 'Turn on Select and tap an element; Claude sees it, and Ask about it here asks about it.',
  };

  protected readonly project = computed(() => this.workspace.project(this.projectId()));
  /** The chat's app as the hub last told: loaded as it opens, then from the stream. */
  private readonly loaded = signal<AppView | null>(null);
  protected readonly view = computed(() => {
    const chatId = this.chatId();
    const loaded = this.loaded();
    return loaded?.chatId !== chatId ? null : loaded;
  });
  /** The project cannot have an app of its own: its workflows' changes cannot be put together. */
  protected readonly apart = computed(() => this.own() && this.view() !== null && this.view()?.together === undefined);
  protected readonly failure = signal('');
  /** The branch the project's own app is being put on; null while it is on one. */
  protected readonly moving = signal<string | null>(null);
  protected readonly branchName = computed(() => this.moving() ?? this.view()?.together?.base ?? "the folder's commit");
  /** A start or a restart was held back: its commands are new to this project, and wait for the person. */
  protected readonly confirming = signal(false);
  /** The launch commands to read before they run, where there are such. */
  protected readonly toConfirm = computed(() => commandsToConfirm(this.view(), this.confirming()));
  protected readonly commandText = computed(() => (this.toConfirm() ?? []).join('\n'));
  protected readonly server = computed(() => shownServer(this.view()?.run ?? null));
  protected readonly running = computed(() => isRunning(this.view()?.run ?? null));
  /** Where the app is shown: the slot's own origin, never the workbench's. */
  protected readonly origin = computed(() => {
    const slot = this.view()?.run?.slot;
    return slot === null || slot === undefined || this.server()?.state !== 'running' ? '' : slotOrigin(location, slot);
  });
  /** The page of the app in sight, as the overlay tells it. */
  protected readonly path = signal('/');
  private readonly title = signal('');
  /** Whether the overlay in the page answered: it takes messages then. */
  private readonly ready = signal(false);
  protected readonly selection = signal<OverlaySelection | null>(null);
  /** The size the app has to lay itself out in: the frame's, in CSS pixels. */
  private readonly frameSize = signal<{ width: number; height: number } | null>(null);
  protected readonly selectionName = computed(() => {
    const picked = this.selection();
    return picked === null ? null : elementName(picked);
  });
  protected readonly picking = signal(false);
  /** What workflows whose chat is not open showed on the project's own app, until the person looks. */
  protected readonly offers = signal<ReadonlyMap<string, AppShow>>(new Map());
  /** What Claude last showed on this app, and its options. */
  protected readonly shown = signal<AppShow | null>(null);
  protected readonly options = computed(() => this.shown()?.options ?? []);
  protected readonly chosen = signal<number | null>(null);
  protected readonly outlineMissing = signal(false);
  protected readonly notice = signal('');
  protected readonly pointer = computed(() => {
    const show = this.shown();
    if (show === null) return null;
    const from = this.workspace.chat(show.chatId)?.title ?? '';
    return { from: from === '' ? '' : `“${from}”`, note: show.note, what: showWhat(show) };
  });
  /** What the person told Claude they think of its shows and their options, by `reactionKey`: kept while the page is open. */
  private readonly reactions = signal<ReadonlyMap<string, Reaction>>(new Map());
  /** Why a like or a dislike did not reach the chat. */
  protected readonly unsent = signal('');
  /** The menu of what Claude showed: like it, dislike it or comment on it, and the same for the option being tried. */
  protected readonly shownMenu = computed<MenuEntry[]>(() => {
    const show = this.shown();
    if (show === null) return [];
    const chosen = this.chosen();
    const items = this.feedback(null);
    if (chosen !== null && show.options[chosen] !== undefined) items.push('separator', ...this.feedback(chosen));
    items.push('separator', { label: 'Clear', icon: 'x', run: () => this.clearShown() });
    return items;
  });
  /** Each option's menu: like it, dislike it or comment on it, or have it built. */
  protected readonly optionMenus = computed<MenuEntry[][]>(() =>
    this.options().map((_, index) => [
      ...this.feedback(index),
      'separator',
      { label: `Build option ${LETTERS[index]}`, icon: 'sparkle', run: () => this.build(index) },
    ]),
  );
  protected readonly tabs = computed<readonly DockTab[]>(() => {
    const problems = this.view()?.run?.problems.length ?? 0;
    return [
      this.own()
        ? { id: 'chat', label: this.layout.wide() ? 'Workflows' : 'Chats', icon: 'chat', count: this.offers().size || undefined, title: 'The chats of the workflows in the app (J and K go through them), and which are in it' }
        : { id: 'chat', label: 'Chat', icon: 'chat', title: "The workflow's chat: A asks it about the selected element" },
      { id: 'marks', label: 'Marks', icon: 'markup', count: this.markup.drafts().length || undefined, title: 'Your marks on the app, to send to Claude in one message, and Claude’s' },
      { id: 'element', label: 'Element', icon: 'pointer', title: 'The element selected in the app: its properties to change in Mark up, and the components it is in' },
      { id: 'log', label: 'Log', icon: 'terminal', count: problems || undefined, title: "What went wrong in the app, and its servers' output" },
    ];
  });

  /** Whose app this is, as what is kept of it is named: the workflow, or the project. */
  private readonly of = computed(() => this.chatId() ?? `project.${this.projectId()}`);
  /** The app has the whole window, the pill and the dock over it. A phone has no full screen yet. */
  protected readonly full = computed(() => this.layout.wide() && this.layout.full() === this.of());
  /** The dock's tab open over the app in full screen. */
  protected readonly dockTab = computed(() => (this.full() ? this.bench().shown() : null));
  /** In full screen, what Claude showed waits in the pill: whether its card is open, and whether it was since the show. */
  protected readonly cardOpen = signal(false);
  protected readonly cardUnseen = signal(false);
  /** The pill is where the page to go to is typed. */
  protected readonly pageAsked = signal(false);
  /** The turn of the workflow talked to ended while its chat was out of sight in full screen. */
  private readonly finished = signal(false);
  /** The workflows this app is of. */
  private readonly inApp = computed(() => {
    const chatId = this.chatId();
    if (chatId === null) return this.together.chats(this.projectId());
    const chat = this.workspace.chat(chatId);
    return chat === undefined ? [] : [chat];
  });
  protected readonly pill = computed(() => pillState(this.inApp(), this.talking(), this.finished()));
  /** Mark up's key: with ⌥ in full screen, where the app has the keyboard. */
  protected readonly markupHint = computed(() => (this.full() ? '⌥M' : 'M'));

  /** The last show the stream told of: the one before the page opened is not shown again. */
  private lastTold: object | null = inject(Live).shown()?.show ?? null;
  /** The workflows and projects whose app this page started, once each: Stop is not undone by the page itself. */
  private readonly started = new Set<string>();
  /** The page asked of the frame, and what to do once the overlay in it answers. */
  private wanted = '/';
  private greeting: ReturnType<typeof setInterval> | undefined;
  private told: string | null = null;
  /** The mark whose pin was clicked, until the elements it picks are told. */
  private pinChosen: string | null = null;
  /** Waiting for where the marks are on the page, for a Send. */
  private measuring: ((measured: { boxes: Record<string, Box | null> }) => void) | null = null;

  constructor() {
    // The workflow's app: its launch file and its run, and the app started if it is not running.
    effect(() => {
      const projectId = this.projectId();
      const chatId = this.chatId();
      untracked(() => {
        this.reset();
        this.markup.load(this.of());
        // In full screen again where it was left so.
        this.layout.full.set(localStorage.getItem(fullKey(this.of())) === '1' ? this.of() : null);
        void this.load(projectId, chatId);
      });
    });
    // The dock slid away again: the app under it has the keyboard back.
    let over: string | null = null;
    effect(() => {
      const open = this.dockTab();
      const full = this.full();
      untracked(() => {
        if (full && over !== null && open === null) this.frame()?.nativeElement.focus();
        over = open;
      });
    });
    // A turn that ends with its chat out of sight is said on the pill, until the chat is opened or works again.
    let was: { id: string; status: string } | null = null;
    effect(() => {
      const chat = this.inApp().find((one) => one.id === this.talking());
      const unseen = this.full() && this.dockTab() !== 'chat';
      untracked(() => {
        if (!unseen || chat === undefined || was?.id !== chat.id || chat.status === 'busy') this.finished.set(false);
        else if (was.status === 'busy') this.finished.set(true);
        was = chat === undefined ? null : { id: chat.id, status: chat.status };
      });
    });
    // Mark up's tool and marks, drawn on the page as they change.
    effect(() => {
      const message: ToOverlay = { source: 'schematic', kind: 'markup', on: this.markup.on(), tool: this.markup.tool() };
      if (this.ready()) untracked(() => this.post(message));
    });
    effect(() => {
      const message: ToOverlay = {
        source: 'schematic',
        kind: 'marks',
        drafts: [...this.markup.drafts()],
        sent: [...this.markup.sent()],
        claude: [...this.markup.claude()],
        selected: this.markup.selected(),
        ...this.addressing(),
      };
      if (this.ready()) untracked(() => this.post(message));
    });
    effect(() => {
      const told = this.live.apps().get(this.chatId() ?? this.project()?.path ?? '');
      if (told !== undefined) untracked(() => this.loaded.set(told));
    });
    // The workflow whose chat is in sight beside the project's own app: its turns end without a notification here.
    effect(() => this.together.inSight.set(this.own() ? this.talking() : null));
    // The frame loads the page wanted once the app is shown on a port.
    effect(() => {
      const frame = this.frame()?.nativeElement;
      const origin = this.origin();
      if (frame === undefined || origin === '') return;
      untracked(() => {
        this.ready.set(false);
        frame.src = `${origin}${this.wanted}`;
      });
    });
    // What the workflow's Claude shows on its app, here in place.
    effect(() => {
      const told = this.live.shown();
      const path = this.project()?.path;
      if (told === null || told.surface !== 'app' || path === undefined || told.projectPath !== path || told.show === this.lastTold) return;
      this.lastTold = told.show;
      const show = told.show;
      untracked(() => this.hear(show));
    });
    // A show asked for from a chat (a click on its card).
    effect(() => {
      const chatId = this.chatId();
      const projectId = this.projectId();
      if (this.shows.askedApp() === null) return;
      untracked(() => {
        const show = chatId === null ? this.shows.takeSharedApp((id) => this.workspace.chat(id)?.projectId === projectId) : this.shows.takeApp(chatId);
        if (show !== null) {
          if (chatId === null) this.together.open(projectId, show.chatId);
          this.bench().showSurface();
          this.apply(show);
          this.openCard();
        }
      });
    });
    // The frame's size, which decides the app's layout (a desktop one or a phone one).
    effect((onCleanup) => {
      const frame = this.frame()?.nativeElement;
      if (frame === undefined) return this.frameSize.set(null);
      const observer = new ResizeObserver(() => {
        const size = { width: Math.round(frame.clientWidth), height: Math.round(frame.clientHeight) };
        const was = untracked(this.frameSize);
        if (was === null || was.width !== size.width || was.height !== size.height) this.frameSize.set(size);
      });
      observer.observe(frame);
      onCleanup(() => observer.disconnect());
    });
    // What the person has in sight, for Claude (app_view).
    effect(() => {
      const projectId = this.projectId();
      const chatId = this.chatId();
      const own = chatId === null;
      const sight = {
        chatId,
        beside: own ? this.talking() : null,
        server: this.view()?.run?.shown ?? '',
        path: this.path(),
        title: this.title(),
        selection: this.selection(),
        frame: this.frameSize(),
        marks: this.markup.drafts().map((mark) => (own ? { ...briefMark(mark), to: this.who(mark) } : briefMark(mark))),
      };
      untracked(() => {
        if (this.told !== null && this.told !== projectId) this.sight.publish(this.told, 'app', null);
        this.told = projectId;
        this.sight.publish(projectId, 'app', sight);
      });
    });
    effect(() => {
      document.title = `App · ${this.project()?.name ?? 'Project'}`;
    });
  }

  ngOnDestroy(): void {
    clearInterval(this.greeting);
    if (this.layout.full() === this.of()) this.layout.full.set(null);
    this.together.leave();
    if (this.told !== null) this.sight.publish(this.told, 'app', null);
  }

  /** On the project's own app, who marks can be for, for the note box on the page. */
  private addressing(): Pick<Extract<ToOverlay, { kind: 'marks' }>, 'recipients' | 'recipient'> {
    return this.own() ? { recipients: this.recipients(), recipient: this.usual() } : {};
  }

  /**
   * What a workflow's Claude showed on its app, here in place. On the project's own app only what the workflow whose chat
   * is open shows takes the page; what another shows is offered beside it.
   */
  private hear(show: AppShow): void {
    if (this.own() ? !show.shared : show.shared === true || show.chatId !== this.chatId()) return;
    if (!this.own() || show.chatId === this.talking()) {
      this.dropOffer(show.chatId);
      this.apply(show);
      return;
    }
    this.offers.update((offers) => {
      const next = new Map(offers);
      next.delete(show.chatId);
      return next.set(show.chatId, show);
    });
  }

  protected dropOffer(chatId: string): void {
    if (!this.offers().has(chatId)) return;
    this.offers.update((offers) => new Map([...offers].filter(([id]) => id !== chatId)));
  }

  /** Shows what a workflow whose chat was not open had shown, with its chat beside it. */
  protected takeOffer(chatId: string): void {
    const show = this.offers().get(chatId);
    if (show === undefined) return;
    this.dropOffer(chatId);
    this.talkTo(chatId);
    this.bench().showSurface();
    this.apply(show);
    this.openCard();
  }

  /** Opens a workflow's chat beside the project's own app. */
  private talkTo(chatId: string): void {
    const beside = this.beside();
    if (beside !== undefined) beside.pick(chatId);
    else this.together.open(this.projectId(), chatId);
  }

  private reset(): void {
    this.loaded.set(null);
    this.failure.set('');
    this.confirming.set(false);
    this.selection.set(null);
    this.offers.set(new Map());
    this.shown.set(null);
    this.chosen.set(null);
    this.outlineMissing.set(false);
    this.notice.set('');
    this.unsent.set('');
    this.path.set('/');
    this.title.set('');
    this.wanted = '/';
    this.cardOpen.set(false);
    this.cardUnseen.set(false);
    this.pageAsked.set(false);
    this.markup.on.set(false);
    this.markup.tool.set('select');
    this.measuring?.({ boxes: {} });
    this.measuring = null;
  }

  private async load(projectId: string, chatId: string | null): Promise<void> {
    const here = () => this.projectId() === projectId && this.chatId() === chatId;
    try {
      const view = await this.api.app(projectId, chatId);
      if (!here()) return;
      this.hearApp(view);
      const key = chatId ?? projectId;
      if (view.run === null && view.error === null && view.servers.length > 0 && !this.started.has(key)) {
        this.started.add(key);
        const running = await this.api.startApp(projectId, chatId);
        if (here()) this.hearApp(running);
      }
    } catch (error) {
      if (here()) this.failure.set(error instanceof Error ? error.message : String(error));
    }
  }

  /** The app as the hub answered it: the project's own is what the Workflows tab lists by, too. */
  private hearApp(view: AppView): void {
    this.loaded.set(view);
    if (view.chatId === null) this.together.heard(this.projectId(), view);
  }

  private async act(call: (projectId: string, chatId: string | null) => Promise<AppView>): Promise<void> {
    const chatId = this.chatId();
    try {
      this.failure.set('');
      this.started.add(chatId ?? this.projectId());
      this.hearApp(await call(this.projectId(), chatId));
    } catch (error) {
      this.failure.set(error instanceof Error ? error.message : String(error));
    }
  }

  /** Starts or restarts, and says when the hub held it back: commands new to this project are read first. */
  private async launch(call: (projectId: string, chatId: string | null) => Promise<AppView>): Promise<void> {
    await this.act(call);
    this.confirming.set(this.view()?.unconfirmed != null);
  }

  protected start(): void {
    void this.launch((projectId, chatId) => this.api.startApp(projectId, chatId));
  }

  protected restart(): void {
    void this.launch((projectId, chatId) => this.api.restartApp(projectId, chatId));
  }

  /** Starts the commands shown: only here is their print sent, where the person has them in front of them. */
  protected confirm(): void {
    const view = this.view();
    const print = view?.print ?? undefined;
    if (view === null || print === undefined) return;
    void this.launch((projectId, chatId) => (view.run === null ? this.api.startApp(projectId, chatId, print) : this.api.restartApp(projectId, chatId, print)));
  }

  protected stop(): void {
    void this.act((projectId, chatId) => this.api.stopApp(projectId, chatId));
  }

  /** Puts the project's own app on another branch: the workflows that build on it can be in it. */
  protected onBranch(base: string): void {
    this.moving.set(base);
    void this.act((projectId) => this.api.setAppWorkflows(projectId, { base })).finally(() => this.moving.set(null));
  }

  /** Opens the project's branches, for the one its own app is on. */
  protected pickBranch(): void {
    const together = this.view()?.together;
    if (!together?.remote) return;
    const workflows = new Map<string, number>();
    for (const { base, state } of together.members) if (base !== null && state !== 'folder') workflows.set(base, (workflows.get(base) ?? 0) + 1);
    this.branches.picking.set({ projectId: this.projectId(), app: { remote: together.remote, base: together.base, workflows, choose: (name) => this.onBranch(name) } });
  }

  protected showServer(name: string): void {
    this.wanted = '/';
    void this.act((projectId, chatId) => this.api.showServer(projectId, chatId, name));
  }

  /**
   * On a phone, in full screen, or while Mark up's tools fill the row, the ⋯ button: which server to see, the page in a
   * tab of its own, and Start, Restart or Stop; in full screen also the page to go to, and Reload.
   */
  protected openMore(button: HTMLElement): void {
    const view = this.view();
    if (view === null) return;
    const shown = view.run?.shown ?? null;
    const items: MenuEntry[] = [];
    if (this.full() && this.origin() !== '') {
      items.push({ label: 'Go to a page…', icon: 'globe', run: () => this.askPage(true) }, { label: 'Reload the page', icon: 'refresh', run: () => this.reload() }, 'separator');
    }
    if (view.together?.remote && (this.full() || !this.layout.wide())) {
      items.push({ label: `On ${this.branchName()}: choose another`, icon: 'branch', run: () => this.pickBranch() });
      if (view.servers.length > 0) items.push('separator');
    }
    if (view.run !== null && view.servers.length > 1) {
      for (const name of view.servers) items.push({ label: `Show ${name}`, icon: 'monitor', checked: name === shown, run: () => this.showServer(name) });
      items.push('separator');
    }
    const origin = this.origin();
    if (origin !== '') items.push({ label: 'Open in a new tab', icon: 'open', run: () => void window.open(`${origin}${this.path()}`, '_blank', 'noopener') });
    if (this.running()) {
      items.push({ label: 'Restart', icon: 'refresh', run: () => this.restart() }, { label: 'Stop', icon: 'stop', run: () => this.stop() });
    } else if (view.servers.length > 0) {
      items.push({ label: 'Start', icon: 'play', run: () => this.start() });
    }
    this.contextMenu.toggle(items, button);
  }

  /** Gives the app the whole window, or takes it back: kept for this workflow (or project), on this device. */
  protected setFull(on: boolean): void {
    if (on === this.full() || (on && (!this.layout.wide() || this.origin() === ''))) return;
    if (on) localStorage.setItem(fullKey(this.of()), '1');
    else localStorage.removeItem(fullKey(this.of()));
    this.cardOpen.set(false);
    this.pageAsked.set(false);
    this.layout.full.set(on ? this.of() : null);
    // The button pressed is gone: the app has the keyboard in full screen, the page has it back after.
    if (on) this.frame()?.nativeElement.focus();
    else this.surface()?.nativeElement.focus();
  }

  /** The pill's field for the page to go to, instead of its buttons. */
  protected askPage(on: boolean): void {
    this.pageAsked.set(on);
    if (on) afterNextRender(() => this.surface()?.nativeElement.querySelector<HTMLInputElement>('app-pill .address input')?.select(), { injector: this.injector });
    else this.frame()?.nativeElement.focus();
  }

  /** Opens what Claude showed at the pill: it is seen then. */
  private openCard(): void {
    this.cardOpen.set(true);
    this.cardUnseen.set(false);
  }

  protected toggleCard(): void {
    if (this.cardOpen()) this.cardOpen.set(false);
    else this.openCard();
  }

  /** Opens a page of the app in the frame. */
  protected go(path: string): void {
    const page = path.trim() === '' ? '/' : path.trim().startsWith('/') ? path.trim() : `/${path.trim()}`;
    this.wanted = page;
    const frame = this.frame()?.nativeElement;
    const origin = this.origin();
    if (frame === undefined || origin === '') return;
    this.ready.set(false);
    frame.src = `${origin}${page}`;
  }

  protected reload(): void {
    this.go(this.path());
  }

  /**
   * Says hello to the overlay in the page as it loads, until it answers: only then does it talk. A page the app loaded
   * by itself (its dev server's reload after a change, a link) is a new one, whose overlay has not heard it yet.
   */
  protected greet(): void {
    clearInterval(this.greeting);
    this.ready.set(false);
    let tries = 0;
    const hello = () => {
      if (this.ready() || ++tries > 40) {
        clearInterval(this.greeting);
        return;
      }
      this.post({ source: 'schematic', kind: 'hello' });
    };
    hello();
    this.greeting = setInterval(hello, 250);
  }

  private post(message: ToOverlay): void {
    const target = this.frame()?.nativeElement.contentWindow;
    const origin = this.origin();
    if (target !== null && target !== undefined && origin !== '') target.postMessage(message, origin);
  }

  protected onMessage(event: MessageEvent): void {
    const frame = this.frame()?.nativeElement;
    if (frame === undefined || event.source !== frame.contentWindow || event.origin !== this.origin()) return;
    const message = readOverlayMessage(event.data);
    if (message === null) return;
    switch (message.kind) {
      case 'ready':
        clearInterval(this.greeting);
        this.ready.set(true);
        this.path.set(message.path);
        this.title.set(message.title);
        this.onReady();
        break;
      case 'route':
        this.path.set(message.path);
        this.title.set(message.title);
        break;
      case 'select': {
        this.selection.set(this.inProject(message.selection));
        this.notice.set('');
        if (this.picking()) this.setPicking(false);
        // The workbench's keys (A, Esc, ]) work again: the click went to the frame.
        this.surface()?.nativeElement.focus();
        break;
      }
      case 'outlined':
        this.outlineMissing.set(!message.found);
        break;
      case 'cleared':
        this.selection.set(null);
        break;
      case 'picked': {
        const picked = message.selection.map((one) => this.inProject(one));
        this.markup.picked.set(picked);
        this.markup.design.set(message.design);
        // The mark of what is picked is the one chosen: a pin's click picks its elements just after.
        this.markup.selected.set(this.pinChosen ?? this.markup.pickedMark()?.id ?? null);
        this.pinChosen = null;
        this.markup.settle();
        this.selection.set(picked[0] ?? null);
        // Properties, beside the page, as a design tool has them; a phone's sheet is not raised for it, and in full
        // screen, where the dock would cover the page, the pill offers them.
        if (picked.length > 0 && this.layout.desktop() && !this.full()) this.bench().show('element');
        break;
      }
      case 'mark':
        this.markup.add({ ...message.mark, targets: message.mark.targets.map((one) => this.inProject(one)) });
        break;
      case 'note':
        this.markup.note(message.id, message.note);
        break;
      case 'to':
        this.markup.give(message.id, message.to);
        break;
      case 'change':
        this.markup.change(
          message.targets.map((one) => this.inProject(one)),
          message.changes,
          message.pin,
          this.path(),
        );
        break;
      case 'chose':
        this.markup.selected.set(message.id);
        this.pinChosen = message.id;
        break;
      case 'key':
        if (!this.markupKey(message.key) && message.key.key === 'Escape' && this.selection() !== null) this.clearSelection();
        break;
      case 'chord':
        // As if it were pressed here: each of these keys is answered in one place.
        document.dispatchEvent(new KeyboardEvent('keydown', { code: message.code, altKey: true, bubbles: true, cancelable: true }));
        break;
      case 'measured':
        this.measuring?.({ boxes: message.boxes });
        this.measuring = null;
        break;
      case 'palette':
        this.markup.swatches.set(message.swatches);
        break;
    }
  }

  /** An element of the page, its components' files made the project's own. */
  private inProject(selection: OverlaySelection): OverlaySelection {
    const server = this.server();
    return server === null ? selection : inProject(selection, server.cwd, this.view()?.workdir ?? '');
  }

  /** The page loaded anew: what was shown on it is shown again. */
  private onReady(): void {
    const show = this.shown();
    if (show?.selector) this.post({ source: 'schematic', kind: 'outline', selector: show.selector, note: show.note });
    const index = this.chosen();
    const option = index === null ? undefined : show?.options[index];
    if (option !== undefined) this.post({ source: 'schematic', kind: 'css', css: option.css, component: option.component });
    if (this.picking()) this.post({ source: 'schematic', kind: 'pick', on: true });
    // Mark up as it was, with its marks: a page loaded anew finds them again by their elements.
    const markup = this.markup;
    this.markup.picked.set([]);
    this.post({ source: 'schematic', kind: 'marks', drafts: [...markup.drafts()], sent: [...markup.sent()], claude: [...markup.claude()], selected: markup.selected(), ...this.addressing() });
    if (markup.on()) this.post({ source: 'schematic', kind: 'markup', on: true, tool: markup.tool() });
  }

  /** Shows what Claude showed: its page, its element outlined, its options with the first one on. */
  private apply(show: AppShow): void {
    if (this.shown() !== show) {
      this.unsent.set('');
      this.cardUnseen.set(!this.cardOpen());
    }
    this.shown.set(show);
    this.outlineMissing.set(false);
    this.chosen.set(show.options.length > 0 ? 0 : null);
    this.markup.claude.set(show.marks ?? []);
    if (show.path !== null && show.path !== this.path()) {
      this.go(show.path);
      return;
    }
    if (this.ready()) this.onReady();
  }

  protected clearShown(): void {
    this.shown.set(null);
    this.cardOpen.set(false);
    this.cardUnseen.set(false);
    this.markup.claude.set([]);
    this.unsent.set('');
    this.chosen.set(null);
    this.outlineMissing.set(false);
    this.post({ source: 'schematic', kind: 'clear' });
    this.post({ source: 'schematic', kind: 'css', css: null, component: null });
    this.selection.set(null);
  }

  protected choose(index: number | null): void {
    this.chosen.set(index);
    const option = index === null ? undefined : this.options()[index];
    this.post({ source: 'schematic', kind: 'css', css: option?.css ?? null, component: option?.component ?? null });
  }

  /** Asks the workflow's chat to build the option on, or another one (from its menu), which goes on first. */
  protected build(index = this.chosen()): void {
    const show = this.shown();
    if (show === null || index === null) return;
    if (index !== this.chosen()) this.choose(index);
    this.draft(buildOption(show, index), show.chatId);
  }

  /** Where a reaction to a show, or to one of its options, is kept: the same show shown again keeps it. */
  private reactionKey(show: AppShow, index: number | null): string {
    return `${show.chatId} ${show.at} ${index ?? 'shown'}`;
  }

  /** What the person told Claude they think of what it showed (`index` null) or of one of its options. */
  protected reactionOf(index: number | null): Reaction | null {
    const show = this.shown();
    return show === null ? null : (this.reactions().get(this.reactionKey(show, index)) ?? null);
  }

  /** Like, Dislike and Comment, on what Claude showed (`index` null) or on one of its options. */
  private feedback(index: number | null): MenuEntry[] {
    const reaction = this.reactionOf(index);
    const option = index === null ? '' : ` option ${LETTERS[index]}`;
    return [
      { label: `Like${option}`, icon: 'thumbs-up', checked: reaction === 'like', run: () => void this.react('like', index) },
      { label: `Dislike${option}`, icon: 'thumbs-down', checked: reaction === 'dislike', run: () => void this.react('dislike', index) },
      { label: index === null ? 'Comment…' : `Comment on${option}…`, icon: 'chat', run: () => this.comment(index) },
    ];
  }

  /**
   * Tells the workflow's chat at once that the person likes or dislikes what Claude showed, or one of its options, in
   * their own words (queued while Claude works). The card says so; once said, the same again sends nothing.
   */
  private async react(reaction: Reaction, index: number | null): Promise<void> {
    const show = this.shown();
    if (show === null) return;
    const key = this.reactionKey(show, index);
    const was = this.reactions().get(key);
    if (was === reaction) return;
    this.reactions.update((now) => new Map(now).set(key, reaction));
    this.unsent.set('');
    // To the workflow that showed it, also where another's chat is open.
    const chatId = show.chatId;
    this.workspace.sending(chatId);
    try {
      await this.api.send(chatId, reactTo(show, reaction, index));
    } catch (error) {
      this.reactions.update((now) => {
        if (now.get(key) !== reaction) return now;
        const next = new Map(now);
        if (was === undefined) next.delete(key);
        else next.set(key, was);
        return next;
      });
      if (this.shown() === show) this.unsent.set(`The ${reaction} did not reach Claude: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Puts what Claude showed, or one of its options, into the box of the workflow's chat, for the person to say more. */
  private comment(index: number | null): void {
    const show = this.shown();
    if (show !== null) this.draft(commentOn(show, index), show.chatId);
  }

  protected setPicking(on: boolean): void {
    this.picking.set(on);
    this.post({ source: 'schematic', kind: 'pick', on });
  }

  protected askForLaunch(): void {
    this.draft(WRITE_LAUNCH);
  }

  /** Puts the selected element into the box of the workflow's chat, in the dock. */
  protected askAbout(): void {
    const picked = this.selection();
    if (picked === null) return;
    this.draft(aboutElement(picked, this.path()));
  }

  /**
   * Puts words into the box of the workflow's chat, in the dock. On the project's own app that is the chat open, or that
   * of `chatId`, which opens; with no workflow in it, a new one starts with them.
   */
  private draft(text: string, chatId: string | null = null): void {
    this.bench().show('chat');
    if (this.own()) {
      const to = chatId ?? this.talking();
      if (to === null) {
        void this.together.start(this.projectId(), text).catch((error: unknown) => this.notice.set(error instanceof Error ? error.message : String(error)));
        return;
      }
      this.talkTo(to);
      // Its chat may still have to take the place of another, or of the list.
      afterNextRender(() => this.docked()?.draft(text), { injector: this.injector });
      return;
    }
    const docked = this.docked();
    if (docked !== undefined) docked.draft(text);
    else afterNextRender(() => this.docked()?.draft(text), { injector: this.injector });
  }

  /** Where a component's file opens: in the workflow whose chat is beside the app, else in the project. */
  private scope(): string[] {
    const chatId = this.talking();
    return chatId === null ? ['/p', this.projectId()] : ['/c', chatId];
  }

  /** A component's file, at its line. */
  protected openFile(component: OverlayComponent): void {
    if (component.file === null) return;
    void this.router.navigate([...this.scope(), 'files'], { queryParams: { path: component.file, line: component.line } });
  }

  /** A component's file on the schema: the sheet that holds it, with its part lit. */
  protected async showOnMap(component: OverlayComponent): Promise<void> {
    const chatId = this.talking();
    if (component.file === null) return;
    const base = `/api/projects/${this.projectId()}/map/`;
    try {
      const states = (await (await fetch(`${base}states`)).json()) as { current?: string };
      const state = states.current ?? 'working';
      const answer = await fetch(`${base}states/${encodeURIComponent(state)}/point?name=${encodeURIComponent(component.file)}`);
      const show = answer.ok ? mapShowOf((await answer.json()) as Pointing, state, chatId ?? '') : null;
      if (show === null) {
        this.notice.set(`${component.file} is not on the schema: scan the project, or look for its folder there.`);
        return;
      }
      // A project's own schema takes no shows: it opens, without the part lit.
      if (chatId !== null) this.shows.ask(show);
      void this.router.navigate([...this.scope(), 'schema']);
    } catch {
      this.notice.set('The schema could not be reached.');
    }
  }

  protected tail(lines: readonly string[]): string {
    return lines.slice(-30).join('\n');
  }

  protected onKey(event: KeyboardEvent): void {
    if (this.chordKey(event)) {
      event.preventDefault();
      return;
    }
    if (this.docked()?.wantsKey(event)) return;
    if (typing(event.target)) return;
    const key: MarkupKey = { key: event.key, shift: event.shiftKey, alt: event.altKey, meta: event.metaKey || event.ctrlKey };
    if (this.markupKey(key) || this.pageKey(key)) {
      event.preventDefault();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.key === 'a' || event.key === 'A') && this.selection() !== null) {
      event.preventDefault();
      this.askAbout();
    } else if (this.own() && !event.shiftKey && (event.key === 'j' || event.key === 'k')) {
      event.preventDefault();
      this.nextChat(event.key === 'j' ? 1 : -1);
    } else if (event.key === 'Escape' && this.selection() !== null) {
      event.preventDefault();
      this.clearSelection();
    }
  }

  /**
   * ⌥F takes and gives back the whole window, and ⌥M is Mark up's M: while typing too, and passed on by the app's page,
   * which has the keyboard once it is clicked. A Mac types a character for them, so they go by the key.
   */
  private chordKey(event: KeyboardEvent): boolean {
    if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.defaultPrevented) return false;
    if (event.code === 'KeyF' && this.layout.wide() && (this.full() || this.origin() !== '')) {
      this.setFull(!this.full());
      return true;
    }
    if (event.code === 'KeyM' && this.origin() !== '') {
      this.setMarkup(!this.markup.on());
      return true;
    }
    return false;
  }

  /** The chat of the next workflow in the project's own app, or of the one before. */
  private nextChat(by: 1 | -1): void {
    this.bench().show('chat');
    const beside = this.beside();
    const step = (tab: Beside | undefined) => {
      tab?.step(by);
      // A chat that opens takes the keys into its box, a moment after it is drawn: the next J or K is the page's.
      afterNextRender(() => setTimeout(() => this.surface()?.nativeElement.focus({ preventScroll: true })), { injector: this.injector });
    };
    if (beside !== undefined) step(beside);
    else afterNextRender(() => step(this.beside()), { injector: this.injector });
  }

  private clearSelection(): void {
    this.selection.set(null);
    this.post({ source: 'schematic', kind: 'clear' });
    const show = this.shown();
    if (show?.selector) this.post({ source: 'schematic', kind: 'outline', selector: show.selector, note: show.note });
  }

  /**
   * Mark up's keys, heard here or passed on by the page: M on and off, V C T P L its tools, ⌘Z and ⇧⌘Z, ⌘Enter sends,
   * Backspace removes the mark chosen, and Esc steps back (the mark chosen, the tool, Mark up). True where it was one.
   */
  private markupKey(key: MarkupKey): boolean {
    const markup = this.markup;
    const letter = key.key.length === 1 ? key.key.toLowerCase() : key.key;
    if (key.alt) return false;
    if (key.meta) {
      if (letter === 'z' && (markup.on() || markup.canUndo() || markup.canRedo())) {
        if (key.shift) this.redo();
        else this.undo();
        return true;
      }
      if (letter === 'Enter' && markup.drafts().length > 0) {
        void this.sendMarks();
        return true;
      }
      return false;
    }
    if (letter === 'm' && !key.shift && this.origin() !== '') {
      this.setMarkup(!markup.on());
      return true;
    }
    if (!markup.on()) return false;
    const tool = TOOLS.find((one) => one.key.toLowerCase() === letter);
    if (tool !== undefined && !key.shift) {
      this.setTool(tool.tool);
      return true;
    }
    if (letter === 'Backspace' || letter === 'Delete') {
      const id = markup.selected() ?? markup.pickedMark()?.id ?? null;
      if (id === null || !markup.drafts().some((mark) => mark.id === id)) return false;
      markup.remove(id);
      return true;
    }
    if (letter === 'Escape') {
      if (markup.picked().length > 0) this.post({ source: 'schematic', kind: 'key', key });
      else if (markup.selected() !== null) markup.selected.set(null);
      else if (markup.tool() !== 'select') this.setTool('select');
      else this.setMarkup(false);
      return true;
    }
    return false;
  }

  /** The page's keys heard here, in Mark up, with elements picked: the arrows nudge them, Enter opens their note. */
  private pageKey(key: MarkupKey): boolean {
    if (!this.markup.on() || this.markup.picked().length === 0 || key.meta) return false;
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter'].includes(key.key)) return false;
    // The note box takes the keys that follow: the page has them.
    if (key.key === 'Enter') this.frame()?.nativeElement.focus();
    this.post({ source: 'schematic', kind: 'key', key });
    return true;
  }

  /** Mark up on or off: the page's own Select (a phone's) goes off with it, and the page has the keys. */
  protected setMarkup(on: boolean): void {
    if (on && this.picking()) this.setPicking(false);
    this.markup.on.set(on);
    if (!on) {
      this.markup.picked.set([]);
      this.markup.selected.set(null);
    }
    if (on) this.frame()?.nativeElement.focus();
  }

  protected setTool(tool: Tool): void {
    this.markup.tool.set(tool);
    if (!this.markup.on()) this.setMarkup(true);
    else this.frame()?.nativeElement.focus();
  }

  protected undo(): void {
    this.markup.undo();
  }

  protected redo(): void {
    this.markup.redo();
  }

  /** A mark chosen in the list: brought into sight on the page. */
  protected chooseMark(id: string): void {
    this.markup.selected.set(this.markup.selected() === id ? null : id);
    if (this.markup.selected() !== null) this.post({ source: 'schematic', kind: 'focus', id });
  }

  /** Where the marks are on the page now, the page's own marks out of sight for a picture; none after a second. */
  private measure(): Promise<{ boxes: Record<string, Box | null> }> {
    this.measuring?.({ boxes: {} });
    return new Promise((done) => {
      const timer = setTimeout(() => {
        if (this.measuring === answer) this.measuring = null;
        done({ boxes: {} });
      }, 1000);
      const answer = (measured: { boxes: Record<string, Box | null> }) => {
        clearTimeout(timer);
        done(measured);
      };
      this.measuring = answer;
      this.post({ source: 'schematic', kind: 'measure' });
    });
  }

  /**
   * Sends the marks to the workflow's chat, in one message the hub words (on the project's own app one to each workflow
   * they are for, those for a new one starting it): where each is on the page now, and with a
   * drawing (or the camera on) a picture of the page, for which the browser asks to share this tab. A browser that
   * cannot takes the person's own screenshot instead, where they gave one. Without either the marks go in words alone,
   * and the Marks tab says so: before Send where the browser cannot, after it (staying in sight) where the share failed.
   */
  protected async sendMarks(): Promise<void> {
    const markup = this.markup;
    const drafts = markup.drafts();
    if (drafts.length === 0 || markup.sending()) return;
    const [projectId, chatId] = [this.projectId(), this.chatId()];
    const here = () => this.projectId() === projectId && this.chatId() === chatId;
    markup.sending.set(true);
    markup.fault.set('');
    try {
      const measured = this.ready() ? await this.measure() : { boxes: {} };
      const marks = drafts.map((mark) => ({ ...mark, box: measured.boxes[mark.id] ?? mark.box }));
      const frame = this.frame()?.nativeElement;
      const wanted = markup.camera() || marks.some((mark) => mark.kind === 'draw' || mark.kind === 'arrow');
      let picture: string | undefined;
      let without = '';
      const shot = this.canPicture ? null : markup.screenshot();
      if (wanted && frame !== undefined && this.canPicture) {
        try {
          picture = await base64(await capture(frame, window, (on) => this.layout.bare.set(on)));
        } catch (error) {
          without = error instanceof DOMException && error.name === 'NotAllowedError' ? 'the tab was not shared.' : error instanceof Error ? error.message : String(error);
        }
      }
      const image = picture !== undefined ? { picture } : shot !== null ? { screenshot: screenshotBase64(shot) } : {};
      const page = { path: this.path(), title: this.title(), frame: this.frameSize(), ...image };
      if (chatId !== null) {
        this.workspace.sending(chatId);
        await this.api.sendMarkup(chatId, { ...page, marks }, this.chatFor(chatId));
        if (!here()) return;
        markup.markSent(marks);
      } else {
        const failed = await this.sendEach(projectId, marks, page, here);
        if (!here()) return;
        if (failed !== '') {
          markup.fault.set(failed);
          this.bench().show('marks');
          return;
        }
      }
      if (without !== '') markup.fault.set(`Sent without a picture: ${without}`);
      // In full screen the app stays clear: the pill says that Claude works on them.
      if (without !== '') this.bench().show('marks');
      else if (!this.full()) this.bench().show('chat');
    } catch (error) {
      if (here()) {
        markup.fault.set(`Not sent: ${error instanceof Error ? error.message : String(error)}`);
        this.bench().show('marks');
      }
    } finally {
      markup.sending.set(false);
    }
  }

  /** The chat of a workflow that marks go to: the one docked beside the app, its main chat or a side chat in its place. */
  private chatFor(workflow: string): string {
    return this.sides.docked(this.workspace.chat(workflow))?.id ?? workflow;
  }

  /**
   * Sends the marks on the project's own app, each to the workflow it is for, and opens the chat of the first of them
   * unless one of theirs is open. Those whose workflow could not take them stay to send; says which, and why.
   */
  private async sendEach(projectId: string, marks: readonly Mark[], page: Omit<MarkupSend, 'marks'>, here: () => boolean): Promise<string> {
    const label = new Map(this.recipients().map((one) => [one.id, one.label]));
    const open = this.talking();
    const sent: Mark[] = [];
    const failed: string[] = [];
    for (const group of byRecipient(marks, this.who)) {
      let to = group.to;
      try {
        if (isNew(to)) {
          to = (await this.together.start(projectId)).id;
          // It is there now: where its marks do not reach it, they are its own to send again.
          if (here()) for (const mark of group.marks) this.markup.give(mark.id, to);
        }
        this.workspace.sending(to);
        await this.api.sendMarkup(to, { ...page, marks: group.marks.map(({ to: _, ...mark }) => mark), shared: true }, this.chatFor(to));
        sent.push(...group.marks.map((mark) => ({ ...mark, to })));
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        failed.push(`${isNew(group.to) ? 'a new workflow' : `“${label.get(group.to) ?? 'the workflow'}”`}: ${why}`);
      }
    }
    if (!here()) return '';
    if (sent.length > 0) this.markup.markSent(sent);
    const first = sent[0]?.to;
    if (first !== undefined) this.talkTo(sent.some((mark) => mark.to === open) && open !== null ? open : first);
    return failed.length === 0 ? '' : `Not sent to ${failed.join('; ')}`;
  }
}
