import { ChangeDetectionStrategy, Component, computed, inject, Injectable, signal } from '@angular/core';
import { SwPush } from '@angular/service-worker';
import { Api } from './api';

/** `checking` until the browser says whether this device is subscribed; `install` on an iPhone outside the app. */
export type NotifyState = 'checking' | 'unsupported' | 'install' | 'blocked' | 'off' | 'on';

export type Device = {
  /** Angular's service worker runs here (the built app): it shows the notifications. */
  worker: boolean;
  push: boolean;
  ios: boolean;
  /** Opened from the Home Screen. */
  standalone: boolean;
  permission: NotificationPermission | null;
};

/** What this device can do, before its subscription is looked up. */
export function support(device: Device): NotifyState {
  if (!device.push || device.permission === null) return device.ios && !device.standalone ? 'install' : 'unsupported';
  if (!device.worker) return 'unsupported';
  return device.permission === 'denied' ? 'blocked' : 'checking';
}

function thisDevice(worker: boolean): Device {
  const agent = navigator.userAgent;
  return {
    worker,
    push: 'PushManager' in window && 'serviceWorker' in navigator,
    // An iPad says it is a Mac, but a Mac has no touch screen.
    ios: /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1),
    standalone: matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true,
    permission: 'Notification' in window ? Notification.permission : null,
  };
}

function bytes(base64url: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64url.replaceAll('-', '+').replaceAll('_', '/')), (char) => char.charCodeAt(0));
}

/** Whether a subscription was made with this key; one that does not say is taken to be. */
function madeWith(subscription: PushSubscription, key: Uint8Array): boolean {
  const own = subscription.options?.applicationServerKey;
  if (!own) return true;
  const kept = new Uint8Array(own);
  return kept.length === key.length && kept.every((byte, at) => byte === key[at]);
}

type Ready = { registration: ServiceWorkerRegistration; key: Uint8Array<ArrayBuffer> };

function subscribe(ready: Ready): Promise<PushSubscription> {
  return ready.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: ready.key });
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const NOTES: Record<NotifyState, string> = {
  checking: 'When Claude finishes a turn in a chat you’re not using.',
  off: 'When Claude finishes a turn in a chat you’re not using.',
  on: 'When Claude finishes a turn in a chat you’re not using.',
  install: 'On the iPhone they need the app: Share, then Add to Home Screen, and open it from there.',
  blocked: 'Notifications are blocked for this app. Allow them in the system’s settings, then reload.',
  unsupported: 'This browser can’t show the app’s notifications.',
};

/**
 * Notifications on this device when a turn ends (Web Push, sent by the hub). Each device subscribes on its own; an
 * iPhone only in the app added to the Home Screen. Angular's service worker shows them and opens the chat on a tap.
 */
@Injectable({ providedIn: 'root' })
export class Notify {
  private readonly api = inject(Api);
  private readonly worker = inject(SwPush, { optional: true })?.isEnabled ?? false;
  readonly state = signal<NotifyState>(support(thisDevice(this.worker)));
  readonly busy = signal(false);
  readonly error = signal('');
  readonly note = computed(() => NOTES[this.state()]);
  private ready: Ready | null = null;

  /** The service worker's registration and the hub's key, fetched ahead so that a tap can subscribe at once. */
  private async prepare(): Promise<Ready> {
    if (this.ready !== null) return this.ready;
    const [registration, { publicKey }] = await Promise.all([navigator.serviceWorker.ready, this.api.pushKey()]);
    this.ready = { registration, key: bytes(publicKey) };
    return this.ready;
  }

  /** At the app's start: says this device's subscription to the hub again (it may have lost it), renewed if the hub's key changed. */
  async sync(): Promise<void> {
    if (this.state() !== 'checking') return;
    try {
      const ready = await this.prepare();
      let subscription = await ready.registration.pushManager.getSubscription();
      if (subscription === null || Notification.permission !== 'granted') {
        this.state.set('off');
        return;
      }
      if (!madeWith(subscription, ready.key)) {
        await subscription.unsubscribe();
        subscription = await subscribe(ready);
      }
      await this.api.subscribePush(subscription.toJSON());
      this.state.set('on');
    } catch (error) {
      this.failed(error);
    }
  }

  /** Runs in the tap: on the iPhone the browser asks for permission only when subscribe() is called there, so nothing is awaited before it. */
  enable(): void {
    this.error.set('');
    this.busy.set(true);
    const subscribing = this.ready !== null ? subscribe(this.ready) : this.prepare().then(subscribe);
    subscribing
      .then((subscription) => this.api.subscribePush(subscription.toJSON()))
      .then(() => this.state.set('on'))
      .catch((error: unknown) => this.failed(error))
      .finally(() => this.busy.set(false));
  }

  async disable(): Promise<void> {
    this.error.set('');
    this.busy.set(true);
    try {
      const subscription = await (await this.prepare()).registration.pushManager.getSubscription();
      if (subscription !== null) {
        await this.api.unsubscribePush(subscription.endpoint);
        await subscription.unsubscribe();
      }
      this.state.set('off');
    } catch (error) {
      this.error.set(reason(error));
    } finally {
      this.busy.set(false);
    }
  }

  private failed(error: unknown): void {
    if (Notification.permission === 'denied') {
      this.state.set('blocked');
      return;
    }
    this.state.set('off');
    // Dismissing the browser's question is no error.
    if (Notification.permission === 'granted') this.error.set(reason(error));
  }
}

const SHORT: Partial<Record<NotifyState, string>> = { install: 'Home Screen app', blocked: 'Blocked', unsupported: 'Unavailable' };

/** Off or on, where this device can have them; otherwise why not, in a word. */
@Component({
  selector: 'app-notify-switch',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (short(); as short) {
      <span class="why" [title]="notify.note()">{{ short }}</span>
    } @else {
      <div class="seg" role="group" aria-label="Notifications" [title]="notify.note()">
        <button type="button" [class.on]="!on()" [attr.aria-pressed]="!on()" [disabled]="waiting()" (click)="on() && notify.disable()">Off</button>
        <button type="button" [class.on]="on()" [attr.aria-pressed]="on()" [disabled]="waiting()" (click)="!on() && notify.enable()">On</button>
      </div>
    }
  `,
  styles: `
    :host { display: inline-flex; }
    .seg button { height: 24px; padding: 0 9px; }
    .seg button:disabled { opacity: 0.6; }
    .why { font-size: var(--fs-xs); font-weight: 500; color: var(--faint); }
    @media (pointer: coarse) { .seg button { height: 32px; padding: 0 14px; } .why { font-size: var(--fs-sm); } }
  `,
})
export class NotifySwitch {
  protected readonly notify = inject(Notify);
  protected readonly on = computed(() => this.notify.state() === 'on');
  protected readonly waiting = computed(() => this.notify.busy() || this.notify.state() === 'checking');
  protected readonly short = computed(() => SHORT[this.notify.state()] ?? '');
}
