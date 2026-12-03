/**
 * The EFB tablet app: the Cards view (M8: career, active job, route status,
 * live performance, cargo), the moving Map (M8: route, flown trail, aircraft, radar
 * ring), the Mission view (M2 Mission Details, approved 2026-12-01: the
 * active job's route, fuel, time and requirements, or "No active job") and
 * the Link view (M0: the link to the desktop app, its version, the sim status
 * and the live position; and the desktop port, which the player sets to the
 * port shown in the desktop's Settings → EFB: link/port-setting.ts). Read-only
 * towards the desktop: the port is kept on the tablet only.
 *
 * Structure adapted from the MSFS 2024 SDK "EFB Template App" sample
 * (Samples/DevmodeProjects/EFB): an App registered with Efb.use(), rendering
 * one AppView. See THIRD_PARTY_NOTICES.md.
 */
import {
  App,
  AppBootMode,
  AppSuspendMode,
  AppView,
  Button,
  Efb,
  TextBox,
  type AppInstallProps,
  type AppViewProps,
  type RequiredProps,
  type TVNode,
} from '@microsoft/msfs-efb-api';
import { EFB_TEXT } from '@smuggler/content';
import { DataStore, FSComponent, Subject, type VNode } from '@microsoft/msfs-sdk';
import { EFB_DEFAULT_PORT, EFB_PORT_RANGE } from '@smuggler/shared';
import { cardsView } from './cards/cards';
import { missionView, statusRows, type EfbRow, type MissionView, type StatusRows } from './format';
import { browserIo } from './link/browser-io';
import { createEfbLink, type EfbLink, type EfbLinkState } from './link/efb-link';
import { loadEfbPort, saveEfbPort, type PortStore } from './link/port-setting';
import { CardsView } from './views/cards-view';
import { el } from './views/dom';
import { createBingSimMapLayer } from './map/bing-sim-map';
import { MovingMapView } from './views/map-view';

import './SmugglerEfbApp.scss';

/** Defined by build.mjs: the app's folder under coui://html_ui/efb_ui/efb_apps/. */
declare const BASE_URL: string;

type ViewId = 'cards' | 'map' | 'mission' | 'link';

/** The view switch, in tab order. */
const VIEWS: { id: ViewId; label: string }[] = [
  { id: 'cards', label: EFB_TEXT.cards.tab },
  { id: 'map', label: EFB_TEXT.map.tab },
  { id: 'mission', label: EFB_TEXT.mission.tabs.mission },
  { id: 'link', label: EFB_TEXT.mission.tabs.link },
];

function rowsTable(rows: readonly EfbRow[]): HTMLElement {
  const table = el('table');
  for (const r of rows) {
    const tr = el('tr');
    tr.appendChild(el('th', r.label));
    tr.appendChild(el('td', r.value));
    table.appendChild(tr);
  }
  return table;
}

/** Rebuilds the Mission view's content. */
function renderMission(container: HTMLElement, view: MissionView): void {
  while (container.firstChild) container.removeChild(container.firstChild);
  if (view.kind === 'none') {
    container.appendChild(el('p', view.text, 'mission-none'));
    return;
  }
  const s = EFB_TEXT.mission.sections;
  container.appendChild(el('h3', view.title, 'mission-title'));
  if (view.modifier) container.appendChild(el('p', `${view.modifier.label}: ${view.modifier.text}`, `mission-modifier mission-modifier-${view.modifier.status}`));
  if (view.radar) container.appendChild(el('p', `${view.radar.label}: ${view.radar.text}`, `mission-radar mission-radar-${view.radar.status}`));
  // A scripted operation (M3 task 2b) or a Pickup Run (M3 task 3a): a step list with statuses.
  for (const steps of [view.operation, view.pickup]) {
    if (!steps) continue;
    container.appendChild(el('h4', steps.title));
    const ops = el('ol', null, 'mission-operation');
    for (const step of steps.steps) {
      const li = el('li', null, `op-${step.status}`);
      li.appendChild(el('span', step.chip, `req-chip op-chip-${step.status}`));
      li.appendChild(el('span', step.text));
      ops.appendChild(li);
    }
    container.appendChild(ops);
  }
  container.appendChild(el('h4', s.route));
  container.appendChild(rowsTable(view.route));
  container.appendChild(el('h4', s.fuel));
  container.appendChild(rowsTable(view.fuel));
  for (const note of view.notes) container.appendChild(el('p', note, 'mission-note'));
  container.appendChild(el('h4', s.requirements));
  const list = el('ul', null, 'mission-requirements');
  for (const r of view.requirements) {
    const li = el('li');
    li.appendChild(el('span', r.chip, `req-chip req-${r.status}`));
    li.appendChild(el('span', r.text));
    list.appendChild(li);
  }
  container.appendChild(list);
}

/** The sim's per-user DataStore (msfs-sdk; GetStoredData/SetStoredData), kept across sessions. */
const portStore: PortStore = {
  get: (key) => DataStore.get<number>(key),
  set: (key, value) => DataStore.set(key, value),
};

const ROWS: { key: keyof StatusRows; label: string }[] = [
  { key: 'connection', label: EFB_TEXT.labels.connection },
  { key: 'appVersion', label: EFB_TEXT.labels.appVersion },
  { key: 'sim', label: EFB_TEXT.labels.sim },
  { key: 'position', label: EFB_TEXT.labels.position },
  { key: 'heading', label: EFB_TEXT.labels.heading },
  { key: 'altitude', label: EFB_TEXT.labels.altitude },
  { key: 'groundSpeed', label: EFB_TEXT.labels.groundSpeed },
];

class SmugglerEfbView extends AppView<RequiredProps<AppViewProps, 'bus'>> {
  private readonly text: { [K in keyof StatusRows]: Subject<string> } = {
    connection: Subject.create(''),
    appVersion: Subject.create(''),
    sim: Subject.create(''),
    position: Subject.create(''),
    heading: Subject.create(''),
    altitude: Subject.create(''),
    groundSpeed: Subject.create(''),
  };

  private link: EfbLink | null = null;
  private readonly view = Subject.create<ViewId>('cards');
  private readonly missionRef = FSComponent.createRef<HTMLDivElement>();
  private readonly cardsRef = FSComponent.createRef<HTMLDivElement>();
  private readonly mapRef = FSComponent.createRef<HTMLDivElement>();
  private readonly tabRefs = VIEWS.map((v) => ({ id: v.id, ref: FSComponent.createRef<HTMLButtonElement>() }));
  private cards: CardsView | null = null;
  private map: MovingMapView | null = null;
  /** The mission last rendered, serialised (the link state changes with every position). */
  private shownMission = '';
  /** The desktop port the link uses (LINK view; same as the desktop's Settings → EFB). */
  private port = EFB_DEFAULT_PORT;
  private readonly portDraft = Subject.create('');
  private readonly portNote = Subject.create('');

  private show(state: EfbLinkState): void {
    const rows = statusRows(state);
    for (const { key } of ROWS) this.text[key].set(rows[key]);
    const json = JSON.stringify(state.mission);
    const container = this.missionRef.getOrDefault();
    if (container && json !== this.shownMission) {
      this.shownMission = json;
      renderMission(container, missionView(state.mission));
    }
    // M8 cards and map (each skips work when nothing it shows changed).
    this.cards?.render(cardsView(state));
    this.map?.update(state);
  }

  /**
   * FSComponent sets JSX props as attributes, so click handlers are attached
   * here, after render (msfs-sdk buildComponent).
   */
  public override onAfterRender(node: VNode): void {
    super.onAfterRender(node);
    for (const tab of this.tabRefs) tab.ref.instance.addEventListener('click', () => this.view.set(tab.id));
    this.cards = new CardsView(this.cardsRef.instance);
    // Sim terrain (deep dive §13): the sim's own map layer behind the moving map (map/bing-sim-map.ts).
    this.map = new MovingMapView(this.mapRef.instance, { simMap: createBingSimMapLayer });
    // The map draws only while shown: draw it as soon as its tab opens.
    this.view.sub((v) => {
      if (v === 'map') this.map?.redraw();
    });
    if (this.link) this.show(this.link.getState());
  }

  private newLink(): EfbLink {
    return createEfbLink({ io: browserIo, port: this.port, onChange: (state) => this.show(state) });
  }

  /** Called once the view is open after its creation: start the link on the stored port. */
  public override onOpen(): void {
    if (!this.link) {
      this.port = loadEfbPort(portStore);
      this.portDraft.set(String(this.port));
      this.link = this.newLink();
    }
    this.show(this.link.getState());
    this.link.start();
  }

  /** SAVE / DEFAULT in the LINK view: a valid port is kept and the link starts over on it. */
  private applyPort(raw: string): void {
    const port = saveEfbPort(portStore, raw);
    if (port === null) {
      this.portNote.set(EFB_TEXT.port.invalid(EFB_PORT_RANGE.min, EFB_PORT_RANGE.max));
      return;
    }
    this.port = port;
    this.portDraft.set(String(port));
    this.portNote.set(EFB_TEXT.port.saved(port));
    this.link?.stop();
    this.link = this.newLink();
    this.show(this.link.getState());
    this.link.start();
  }

  /** Called when the view is closed: stop the link (no sockets or timers left behind). */
  public override onClose(): void {
    this.link?.stop();
    this.map?.suspend();
  }

  public override destroy(): void {
    this.link?.stop();
    this.link = null;
    super.destroy();
  }

  public override render(): VNode {
    return (
      <div class="smuggler-efb">
        <div class="view-tabs">
          {VIEWS.map((v, i) => (
            <button ref={this.tabRefs[i]?.ref} class={this.view.map((current) => (current === v.id ? 'tab active' : 'tab'))}>
              {v.label}
            </button>
          ))}
        </div>
        <div class={this.view.map((v) => (v === 'cards' ? 'view' : 'view hidden'))}>
          <div ref={this.cardsRef} />
        </div>
        <div class={this.view.map((v) => (v === 'map' ? 'view view-map' : 'view view-map hidden'))}>
          <div ref={this.mapRef} class="map-root" />
        </div>
        <div class={this.view.map((v) => (v === 'mission' ? 'view' : 'view hidden'))}>
          <h2>{EFB_TEXT.mission.heading}</h2>
          <div ref={this.missionRef} />
        </div>
        <div class={this.view.map((v) => (v === 'link' ? 'view' : 'view hidden'))}>
          <h2>{EFB_TEXT.heading}</h2>
          <table>
            {ROWS.map(({ key, label }) => (
              <tr>
                <th>{label}</th>
                <td>{this.text[key]}</td>
              </tr>
            ))}
          </table>
          <h4>{EFB_TEXT.port.label}</h4>
          <div class="port-row">
            <TextBox model={this.portDraft} charFilter={(c: string) => c >= '0' && c <= '9'} />
            <Button callback={() => this.applyPort(this.portDraft.get())}>{EFB_TEXT.port.save}</Button>
            <Button callback={() => this.applyPort(String(EFB_DEFAULT_PORT))}>{EFB_TEXT.port.reset}</Button>
          </div>
          <p class="port-hint">{EFB_TEXT.port.hint(EFB_PORT_RANGE.min, EFB_PORT_RANGE.max)}</p>
          <p class="port-note">{this.portNote}</p>
        </div>
      </div>
    );
  }
}

class SmugglerEfbApp extends App {
  /** Name shown under the icon on the tablet. */
  public get name(): string {
    return EFB_TEXT.appName;
  }

  public get icon(): string {
    return `${BASE_URL}/Assets/app-icon.svg`;
  }

  public override BootMode = AppBootMode.COLD;
  public override SuspendMode = AppSuspendMode.SLEEP;

  public override async install(_props: AppInstallProps): Promise<void> {
    Efb.loadCss(`${BASE_URL}/SmugglerEfbApp.css`);
  }

  public render(): TVNode<SmugglerEfbView> {
    return <SmugglerEfbView bus={this.bus} />;
  }
}

Efb.use(SmugglerEfbApp);
