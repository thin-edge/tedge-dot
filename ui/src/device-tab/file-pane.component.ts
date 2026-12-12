import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { IManagedObject, InventoryService } from '@c8y/client';
import { AlertService, CoreModule, ModalService, Permissions, Status } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';
import { RepositoryService, RepositoryType } from '@c8y/ngx-components/repository/shared';
import { BsDropdownModule } from 'ngx-bootstrap/dropdown';
import { BsModalService } from 'ngx-bootstrap/modal';

import { FileEditorComponent } from '../connectors/file-editor.component';
import { ConnectorOperationsService } from '../shared/connector-operations.service';
import type { Draft } from '../shared/drafts';
import { checkFile } from '../shared/file-checks';
import { deviceNameClashes, effectiveServiceName, offlineSince, serviceNameClash, versionWarnings } from '../shared/gateway-checks';
import type { GatewayFile } from '../shared/gateway-files';
import { type Confirmation, type InstallResult, type Step, install } from '../shared/install-flow';
import { measurementChanges } from '../shared/measurement-changes';
import { PickerContextService } from '../shared/picker-context.service';
import { serviceNameOf, setServiceName } from '../shared/service-name';
import { canAddEntries } from '../shared/permissions';
import { maskSecrets } from '../shared/secrets';
import { AddFileComponent } from './add-file.component';
import { ConfirmInstallComponent } from './confirm-install.component';
import { ReplaceEntryComponent } from './replace-entry.component';
import { DiffViewComponent } from './diff-view.component';
import { GatewayFilesService, type HistoryEntry } from './gateway-files.service';
import { fullTime, stepLabel, statusLabel } from './labels';

type View = 'form' | 'toml' | 'changes' | 'history';

/**
 * The selected file of a gateway's OT connectors tab: its status, path and service, the editor's
 * form and TOML views, the Changes and History views, and Install with its steps. Unsent changes
 * are drafts (see drafts.ts), kept until they are installed or discarded.
 */
@Component({
  selector: 'tdot-file-pane',
  imports: [CoreModule, RouterLink, BsDropdownModule, FileEditorComponent, DiffViewComponent],
  template: `
    @let f = file();
    <div class="card-header separator d-flex a-i-center gap-8 flex-wrap">
      <i [c8yIcon]="f.file.kind === 'library' ? 'list' : 'plug'" class="text-muted"></i>
      <div class="card-title text-truncate m-r-8">{{ f.file.name }}.toml</div>
      <span class="text-muted small text-truncate">{{ f.file.type }}</span>
      <div class="m-l-auto d-flex a-i-center gap-8">
        <div class="btn-group btn-group-sm" role="group" [attr.aria-label]="'View' | translate">
          @for (v of views; track v.id) {
            <button type="button" class="btn btn-default" [class.active]="view() === v.id" [attr.aria-pressed]="view() === v.id" [disabled]="!editable()" (click)="show(v.id)">
              {{ v.label | translate }}
            </button>
          }
        </div>
        <div class="dropdown" dropdown container="body" placement="bottom right">
          <button type="button" class="btn btn-default btn-sm btn-icon dropdown-toggle c8y-dropdown" dropdownToggle [attr.aria-label]="'More' | translate">
            <i c8yIcon="ellipsis-v"></i>
          </button>
          <ul class="dropdown-menu dropdown-menu-right" *dropdownMenu>
            <li><button type="button" (click)="pickEntry()">{{ 'Replace with repository entry' | translate }}</button></li>
            <li><button type="button" (click)="upload.click()">{{ 'Replace with uploaded file' | translate }}</button></li>
            <li class="divider"></li>
            @if (canAdd) {
              <li><button type="button" [disabled]="!editable()" (click)="saveToRepository()">{{ 'Save to repository' | translate }}</button></li>
            }
            <li><button type="button" [disabled]="!editable()" (click)="download()">{{ 'Download' | translate }}</button></li>
          </ul>
        </div>
        <input #upload type="file" accept=".toml,text/plain" class="hidden" (change)="onUpload(upload)" />
      </div>
    </div>

    @if (steps().length) {
      <div class="tdot-steps-panel p-16 separator-bottom bg-level-1" role="status" aria-live="polite">
        <div class="d-flex a-i-center m-b-8">
          <strong>{{ panelTitle() | translate }}</strong>
          @if (startedAt(); as t) {
            <span class="text-muted small m-l-8">{{ 'Started' | translate }} {{ t }}</span>
          }
          <div class="m-l-auto">
            @if (result()?.kind === 'failed' || result()?.kind === 'stopped') {
              <button type="button" class="btn btn-default btn-sm" (click)="install()">{{ 'Retry' | translate }}</button>
              <button type="button" class="btn btn-default btn-sm" (click)="closeSteps()">{{ 'Edit' | translate }}</button>
            } @else if (!running()) {
              <button type="button" class="btn btn-clean btn-sm" [attr.aria-label]="'Close' | translate" (click)="closeSteps()"><i c8yIcon="times"></i></button>
            }
          </div>
        </div>
        <ol class="list-unstyled tdot-steps m-b-0">
          @for (s of visibleSteps(); track s.id) {
            <li class="d-flex gap-8">
              <i [c8yIcon]="stepIcon(s)" [class]="stepClass(s)"></i>
              <div>
                <div>{{ stepLabel(s) | translate }}</div>
                <div class="text-muted small">
                  @if (s.operationId) {
                    <a [routerLink]="['/device', device().id, 'control']">{{ s.detail || ('Operation' | translate) }}</a>
                  } @else {
                    {{ s.detail }}
                  }
                </div>
              </div>
            </li>
          }
        </ol>
        @if (result()?.kind === 'pending') {
          <p class="text-muted small m-t-8 m-b-0">{{ 'Runs when the gateway connects.' | translate }}</p>
        }
      </div>
    }

    <div class="tdot-facts p-16 separator-bottom">
      <div>
        <p class="text-label-small m-b-4">{{ 'Status' | translate }}</p>
        <div class="d-flex a-i-center gap-8">
          <span>{{ paneStatus() }}</span>
          @if (f.status.kind === 'written') {
            <a class="small" [routerLink]="['/device', device().id, 'child-devices']">{{ 'Check data' | translate }}</a>
          }
          @if (f.status.kind !== 'new') {
            <button type="button" class="btn btn-link btn-sm p-0" [disabled]="f.status.kind === 'reading' || f.status.kind === 'installing'" (click)="sync()">
              {{ 'Sync from gateway' | translate }}
            </button>
          }
        </div>
      </div>
      <div class="min-width-0">
        <p class="text-label-small m-b-4">{{ 'Path' | translate }}</p>
        <code style="word-break: break-all">{{ f.file.path }}</code>
      </div>
      @if (serviceName(); as service) {
        <div>
          <p class="text-label-small m-b-4">{{ 'Service' | translate }}</p>
          <span>{{ service }}</span>
        </div>
      }
      @if (fromUpload(); as name) {
        <div>
          <p class="text-label-small m-b-4">{{ 'Source' | translate }}</p>
          <span>{{ 'From uploaded file' | translate }} {{ name }}</span>
        </div>
      } @else if (fromEntry(); as entry) {
        <div>
          <p class="text-label-small m-b-4">{{ 'Source' | translate }}</p>
          <span>{{ 'From entry' | translate }} {{ entry }}</span>
        </div>
      }
    </div>

    <div class="inner-scroll flex-grow p-16">
      @if (offline(); as since) {
        <div class="alert alert-warning" role="status">{{ 'Offline since' | translate }} {{ since }}</div>
      }
      @for (w of versionNotes(); track w) {
        <div class="alert alert-warning" role="status">{{ w }}</div>
      }
      @if (f.status.kind === 'new') {
        <div class="alert alert-info" role="status">{{ f.file.type }} {{ 'is new on this gateway. Install declares it first.' | translate }}</div>
      }
      @if (handedNote(); as note) {
        <div class="alert alert-info" role="status">{{ note }}</div>
      }
      @if (movedOn()) {
        <div class="alert alert-warning" role="status">{{ 'The gateway file changed since this edit started.' | translate }}</div>
      }

      @if (editable()) {
        @switch (view()) {
          @case ('changes') {
            @if ((gatewayText() ?? base()) === text()) {
              <p class="text-muted">{{ 'No changes' | translate }}</p>
            } @else {
              <tdot-diff-view [before]="gatewayText() ?? base()" [after]="text()" />
            }
          }
          @case ('history') {
            <div class="d-flex gap-16">
              <ul class="list-unstyled m-b-0" style="min-width: 160px">
                @for (h of history(); track h.id) {
                  <li>
                    <button type="button" class="btn btn-link p-0" [class.text-bold]="h.id === historyPick()?.id" (click)="pickHistory(h)">{{ time(h.time) }}</button>
                  </li>
                } @empty {
                  <li class="text-muted">{{ (history() ? 'No snapshots' : 'Loading') | translate }}</li>
                }
              </ul>
              @if (historyPick(); as h) {
                <div class="flex-grow min-width-0">
                  <div class="d-flex a-i-center m-b-8">
                    <span class="text-muted small">{{ time(h.time) }}</span>
                    <button type="button" class="btn btn-default btn-sm m-l-auto" [disabled]="historyText() === undefined" (click)="loadHistory()">{{ 'Load' | translate }}</button>
                  </div>
                  <pre class="tdot-pre">{{ maskedHistory() }}</pre>
                </div>
              }
            </div>
          }
          @default {
            <tdot-file-editor
              [kind]="f.file.kind"
              [text]="text()"
              (textChange)="onText($event)"
              [checks]="checks()"
              [catalog]="files.catalog()"
              [protocolFixed]="true"
              [fileName]="f.file.name"
              [view]="view() === 'toml' ? 'toml' : 'form'"
              (viewChange)="view.set($event)"
              [editorId]="'tdot-pane-toml'"
              (pointsFromNamespace)="fromNamespace($event)"
            />
          }
        }
      } @else if (f.status.kind === 'missing') {
        <div class="alert alert-warning" role="status">
          <strong>{{ 'Not on gateway' | translate }}</strong>
          <code class="m-l-8">{{ f.file.path }}</code>
          <button type="button" class="btn btn-default btn-sm m-l-8" (click)="startFile()">{{ 'Start from' | translate }}…</button>
        </div>
      } @else {
        <c8y-ui-empty-state [icon]="'file-text'" [title]="emptyTitle() | translate" [horizontal]="true"></c8y-ui-empty-state>
      }

      @if (serviceClash(); as other) {
        <div class="alert alert-danger m-t-8 m-b-0" role="alert">
          {{ 'Service name used by' | translate }} {{ other }}.toml
          <button type="button" class="btn btn-default btn-sm m-l-8" (click)="useOwnServiceName()">{{ 'Use' | translate }} {{ ownServiceName() }}</button>
        </div>
      }
    </div>

    <div class="card-footer separator d-flex a-i-center gap-8">
      @if (f.changes) {
        <span>{{ f.changes }} {{ (f.changes === 1 ? 'change' : 'changes') | translate }}</span>
      }
      <div class="m-l-auto">
        <button class="btn btn-default" type="button" [disabled]="!f.draft || running()" (click)="discard()">{{ 'Discard' | translate }}</button>
        <button class="btn btn-primary" type="button" [class.btn-pending]="running()" [disabled]="!canInstall()" (click)="install()">{{ 'Install' | translate }}</button>
      </div>
    </div>
  `,
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        height: 100%;
        --tdot-editor-height: max(320px, calc(100vh - 520px));
      }
      :host > .card-header,
      :host > .tdot-steps-panel,
      :host > .tdot-facts,
      :host > .card-footer {
        flex-shrink: 0;
      }
      :host > .inner-scroll {
        flex: 1 1 auto;
        min-height: 0;
        overflow: auto;
      }
      .tdot-facts {
        display: flex;
        flex-wrap: wrap;
        column-gap: 48px;
        row-gap: 12px;
      }
      .tdot-steps {
        display: flex;
        flex-wrap: wrap;
        column-gap: 32px;
        row-gap: 8px;
      }
      .tdot-pre {
        max-height: var(--tdot-editor-height);
        overflow: auto;
      }
    `,
  ],
})
export class FilePaneComponent {
  readonly files = inject(GatewayFilesService);
  private readonly ops = inject(ConnectorOperationsService);
  private readonly inventory = inject(InventoryService);
  private readonly repository = inject(RepositoryService);
  private readonly alert = inject(AlertService);
  private readonly modal = inject(ModalService);
  private readonly bsModal = inject(BsModalService);
  private readonly router = inject(Router);
  private readonly pickerContext = inject(PickerContextService);
  private readonly permissions = inject(Permissions);

  readonly file = input.required<GatewayFile>();
  /** A note to show until the change is installed, e.g. points handed from a namespace scan. */
  readonly handedNote = input<string | undefined>(undefined);
  /** The file was discarded and is gone from the list. */
  readonly removed = output<void>();

  readonly views: { id: View; label: string }[] = [
    { id: 'form', label: gettext('Form') },
    { id: 'toml', label: 'TOML' },
    { id: 'changes', label: gettext('Changes') },
    { id: 'history', label: gettext('History') },
  ];
  readonly canAdd = canAddEntries(roles => this.permissions.hasAnyRole(roles));
  readonly stepLabel = stepLabel;
  readonly time = fullTime;

  readonly view = signal<View>('form');
  readonly text = signal('');
  readonly steps = signal<Step[]>([]);
  readonly result = signal<InstallResult | undefined>(undefined);
  readonly running = signal(false);
  readonly startedAt = signal<string | undefined>(undefined);
  readonly requested = signal(false);
  /** What the pane says while it has no content to show. */
  readonly emptyTitle = computed(() => {
    const kind = this.file().status.kind;
    if (kind === 'reading' || this.requested()) {
      return gettext('Reading');
    }
    return kind === 'unknown' ? gettext('Not read') : gettext('Loading');
  });
  readonly history = signal<HistoryEntry[] | undefined>(undefined);
  readonly historyPick = signal<HistoryEntry | undefined>(undefined);
  readonly historyText = signal<string | undefined>(undefined);

  readonly device = this.files.device;
  /** The gateway's content of the file, once loaded. */
  readonly gatewayText = computed(() => this.files.textOf(this.file().source));
  /** What the change started from: the draft's base, else the gateway's content. */
  readonly base = computed(() => this.file().draft?.base ?? this.gatewayText() ?? '');
  /** Whether there is something to edit: a draft, or the gateway's content. */
  readonly editable = computed(() => !!this.file().draft || this.gatewayText() !== undefined);
  readonly movedOn = computed(() => {
    const draft = this.file().draft;
    const current = this.gatewayText();
    // Not for this pane's own install, and not once the gateway has the change.
    return !!draft && !draft.isNew && !this.running() && current !== undefined && current !== draft.base && current !== draft.text;
  });
  readonly checks = computed(() =>
    checkFile(this.file().file.kind, this.text(), {
      catalog: this.files.catalog(),
      protocol: this.file().file.protocol,
      unknownLibrariesAsWarnings: true,
    })
  );
  readonly serviceName = computed(() => (this.file().file.kind === 'connector' ? effectiveServiceName(this.text()) : undefined));
  readonly ownServiceName = computed(() => serviceNameOf(this.file().file.name));
  private readonly others = computed(() =>
    this.files
      .files()
      .filter(o => o.file.kind === 'connector' && o.file.type !== this.file().file.type && o.status.kind !== 'new')
      .flatMap(o => {
        const text = this.files.textOf(o.source);
        return text === undefined ? [] : [{ name: o.file.name, text }];
      })
  );
  readonly serviceClash = computed(() => (this.file().file.kind === 'connector' ? serviceNameClash(this.serviceName(), this.others()) : undefined));
  readonly offline = computed(() => {
    const since = offlineSince(this.device());
    return since ? fullTime(since) : undefined;
  });
  readonly versionNotes = computed(() => {
    const f = this.file().file;
    const first =
      f.kind === 'library' &&
      this.file().status.kind === 'new' &&
      !this.files.files().some(o => o.file.kind === 'library' && o.file.protocol === f.protocol && o.status.kind !== 'new');
    return versionWarnings(this.device(), { firstLibraryOfProtocol: first });
  });
  /** The file a change was uploaded from. */
  readonly fromUpload = computed(() => this.file().draft?.uploaded);
  readonly fromEntry = computed(() => (this.fromUpload() ? undefined : (this.file().draft?.source?.name ?? this.sentEntry())));
  /** The repository entry whose binary the gateway's last send used, if any. */
  readonly sentEntry = signal<string | undefined>(undefined);
  readonly paneStatus = computed(() => statusLabel(this.file().status, true));
  readonly panelTitle = computed(() => {
    const r = this.result();
    if (this.running()) return gettext('Installing');
    if (r?.kind === 'failed' || r?.kind === 'stopped') return gettext('Install failed');
    if (r?.kind === 'pending') return gettext('Install pending');
    return gettext('Installed');
  });
  readonly visibleSteps = computed(() => this.steps().filter(s => !(s.id === 'libraries' && s.state === 'skipped')));
  readonly canInstall = computed(() => {
    const f = this.file();
    return (
      !this.running() &&
      !!f.draft &&
      f.status.kind !== 'installing' &&
      !this.checks().syntax &&
      this.checks().fields.length === 0 &&
      !this.serviceClash()
    );
  });
  readonly maskedHistory = computed(() => maskSecrets(this.historyText() ?? ''));

  private lastType?: string;
  private lastSentUrl?: string;

  constructor() {
    // Another file, or its content arriving: the editor shows the draft, else the gateway's file.
    effect(() => {
      const f = this.file();
      const current = this.gatewayText();
      untracked(() => {
        if (f.file.type !== this.lastType) {
          this.lastType = f.file.type;
          this.view.set('form');
          this.steps.set([]);
          this.result.set(undefined);
          this.history.set(undefined);
          this.historyPick.set(undefined);
          this.requested.set(false);
          this.sentEntry.set(undefined);
          this.text.set(f.draft?.text ?? current ?? '');
          this.lastSentUrl = sentUrlOf(f);
          void this.findSentEntry();
          this.readIfUnknown();
        } else {
          // A new send, such as an install, has its own source.
          if (sentUrlOf(f) !== this.lastSentUrl) {
            this.lastSentUrl = sentUrlOf(f);
            this.sentEntry.set(undefined);
            void this.findSentEntry();
          }
          if (!f.draft) {
            this.text.set(current ?? '');
          }
        }
        // A change that is on the gateway now is done.
        if (f.draft && current !== undefined && f.draft.text === current && !this.running()) {
          this.files.dropDraft(f.file.type);
        }
      });
    });
  }

  show(view: View): void {
    this.view.set(view);
    if (view === 'history' && !this.history()) {
      void this.files.history(this.file().file.type).then(
        h => this.history.set(h),
        () => this.history.set([])
      );
    }
  }

  onText(text: string): void {
    this.text.set(text);
    const f = this.file();
    const draft = this.files.draft(f.file.type);
    const base = draft?.base ?? this.gatewayText() ?? '';
    if (!draft?.isNew && text === base) {
      this.files.dropDraft(f.file.type);
      return;
    }
    this.files.saveDraft(f.file.type, {
      text,
      base,
      started: draft?.started ?? new Date().toISOString(),
      kind: f.file.kind,
      protocol: f.file.protocol,
      isNew: draft?.isNew,
      source: draft?.source,
      uploaded: draft?.uploaded,
    });
  }

  /** Where the content came from after it was replaced: an entry, an uploaded file, or neither. */
  private setOrigin(origin: Pick<Draft, 'source' | 'uploaded'>): void {
    const type = this.file().file.type;
    const draft = this.files.draft(type);
    if (draft) {
      this.files.saveDraft(type, { ...draft, source: origin.source, uploaded: origin.uploaded });
    }
  }

  async discard(): Promise<void> {
    const f = this.file();
    const ok = await this.modal
      .confirm(gettext('Discard changes?'), `${f.file.name}.toml`, Status.WARNING, { ok: gettext('Discard'), cancel: gettext('Cancel') })
      .then(r => r !== false)
      .catch(() => false);
    if (!ok) {
      return;
    }
    const wasNew = !!this.files.draft(f.file.type)?.isNew && f.status.kind === 'new';
    this.files.dropDraft(f.file.type);
    this.text.set(this.gatewayText() ?? '');
    if (wasNew) {
      this.removed.emit();
    }
  }

  sync(): void {
    this.requested.set(true);
    this.files.requestSnapshot(this.file().file).catch(e => this.alert.addServerFailure(e));
  }

  closeSteps(): void {
    this.steps.set([]);
    this.result.set(undefined);
  }

  async install(): Promise<void> {
    const f = this.file();
    const text = this.text();
    const checks = this.checks();
    this.running.set(true);
    this.result.set(undefined);
    this.startedAt.set(fullTime(new Date().toISOString()));
    try {
      const problems = [
        ...(checks.syntax ? [`Line ${checks.syntax.line}: ${checks.syntax.message}`] : []),
        ...checks.fields.map(p => `${p.label}: ${p.message}`),
        ...(this.serviceClash() ? [`Service name used by ${this.serviceClash()}.toml`] : []),
      ];
      const warnings = [
        ...checks.warnings.map(p => `${p.label}: ${p.message}`),
        ...(f.file.kind === 'connector' ? deviceNameClashes(text, this.others()).map(c => `Device ${c.device} is also in ${c.file}.toml`) : []),
        ...this.versionNotes(),
      ];
      const changes = f.draft?.isNew ? [] : measurementChanges(f.file, this.base(), text, this.files.catalog());
      const entry = await this.unchangedEntry(text);
      const steps = this.files.installSteps(q => this.confirm(q), () => undefined);
      const result = await install(steps, { file: f.file, text, problems, warnings, measurementChanges: changes, entry }, s => this.steps.set(s));
      this.result.set(result);
      if (result.kind === 'cancelled') {
        this.steps.set([]);
      }
      if (result.kind === 'written') {
        this.files.dropDraft(f.file.type);
      }
    } catch (e) {
      this.alert.addServerFailure(e);
    } finally {
      this.running.set(false);
    }
  }

  stepIcon(s: Step): string {
    return { done: 'check-circle', skipped: 'check-circle', running: 'circle-o-notch', failed: 'exclamation-circle', pending: 'clock-o', waiting: 'circle-o' }[s.state];
  }

  stepClass(s: Step): string {
    return { done: 'text-success', skipped: 'text-success', running: 'icon-spin text-info', failed: 'text-danger', pending: 'text-warning', waiting: 'text-muted' }[s.state];
  }

  useOwnServiceName(): void {
    const text = setServiceName(this.text(), this.ownServiceName());
    if (text !== undefined) {
      this.onText(text);
    }
  }

  /** Replace with repository entry: the entries of the file's type for this gateway, in a dialog. */
  pickEntry(): void {
    const deviceType = this.device()['type'];
    this.bsModal.show(ReplaceEntryComponent, {
      initialState: {
        scope: { type: this.file().file.type, deviceType: typeof deviceType === 'string' ? deviceType : undefined },
        current: this.text(),
        onReplace: (entry: IManagedObject, text: string) => this.replaceWith(entry, text),
      },
      class: 'modal-lg',
    });
  }

  private replaceWith(entry: IManagedObject, text: string): void {
    this.onText(text);
    this.setOrigin({ source: { entryId: String(entry.id), name: String(entry['name'] ?? '') } });
    this.view.set('changes');
  }

  async onUpload(input: HTMLInputElement): Promise<void> {
    const picked = input.files?.[0];
    input.value = '';
    if (picked) {
      this.onText(await picked.text());
      this.setOrigin({ uploaded: picked.name });
      this.view.set('changes');
    }
  }

  async saveToRepository(): Promise<void> {
    const f = this.file();
    try {
      await this.repository.create(
        {
          version: `${f.file.name}.toml (${this.device()['name'] ?? this.device().id})`,
          description: '',
          deviceType: undefined,
          configurationType: f.file.type,
          binary: { file: new File([this.text()], `${f.file.name}.toml`, { type: 'text/plain' }) },
        },
        RepositoryType.CONFIGURATION
      );
      this.alert.success(gettext('Saved to repository.'));
    } catch (e) {
      this.alert.addServerFailure(e);
    }
  }

  download(): void {
    const url = URL.createObjectURL(new Blob([this.text()], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.file().file.name}.toml`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async pickHistory(h: HistoryEntry): Promise<void> {
    this.historyPick.set(h);
    this.historyText.set(undefined);
    const text = await this.files.snapshotText(h.id);
    if (this.historyPick()?.id === h.id) {
      this.historyText.set(text);
    }
  }

  loadHistory(): void {
    const text = this.historyText();
    if (text !== undefined) {
      this.onText(text);
      this.setOrigin({});
      this.view.set('changes');
    }
  }

  /** Not on the gateway: give the file content, from Add file's starts. */
  startFile(): void {
    const f = this.file();
    this.bsModal.show(AddFileComponent, {
      initialState: {
        device: this.device(),
        fixed: f.file,
        existing: this.files.files().map(o => o.file.type),
        onCreated: (text: string, source?: { entryId: string; name: string }) => {
          this.files.saveDraft(f.file.type, { text, base: '', started: new Date().toISOString(), kind: f.file.kind, protocol: f.file.protocol, isNew: true, source });
          this.text.set(text);
        },
      },
      class: 'modal-lg',
      ignoreBackdropClick: true,
    });
  }

  /** Points from a namespace scan: the picker comes back here with them as a change. */
  fromNamespace(d?: number): void {
    const f = this.file();
    const config = this.checks().config;
    const device = d === undefined ? undefined : String(config?.['device']?.[d]?.['name'] ?? '') || undefined;
    this.pickerContext.set({
      kind: f.file.kind,
      protocol: String((f.file.kind === 'library' ? config?.['library']?.['protocol'] : config?.['connector']?.['protocol']) ?? f.file.protocol ?? ''),
      name: f.file.name,
      description: '',
      fileName: f.file.name,
      deviceType: '',
      text: this.text(),
      device,
      gatewayId: String(this.device().id),
      tabType: f.file.type,
    });
    void this.router.navigate(['/ot-connectors', 'namespace'], { queryParams: { from: 'editor' } });
  }

  /** The one question of an install. */
  private confirm(question: Confirmation): Promise<boolean> {
    return new Promise(resolve => {
      const ref = this.bsModal.show(ConfirmInstallComponent, {
        initialState: { fileName: `${this.file().file.name}.toml`, question, answer: resolve },
        class: 'modal-lg',
        ignoreBackdropClick: true,
      });
      ref.onHidden?.subscribe(() => resolve(false));
    });
  }

  /** A file never read: one snapshot request, so the pane has something to show. */
  /** Read on selection, quietly: when it is refused, the file stays Not read and Sync from gateway says why. */
  private readIfUnknown(): void {
    const f = this.file();
    if (f.status.kind === 'unknown' && !f.source && !f.draft) {
      this.requested.set(true);
      this.files.requestSnapshot(f.file).catch(() => this.requested.set(false));
    }
  }

  /** The draft's repository entry, when the text is still that entry's: it is sent as it is. */
  private async unchangedEntry(text: string): Promise<{ id: string; name: string; url: string } | undefined> {
    const source = this.file().draft?.source;
    if (!source) {
      return undefined;
    }
    try {
      const { data } = await this.inventory.detail(source.entryId);
      return data['url'] && (await this.ops.entryText(data)) === text ? { id: String(data.id), name: String(data['name'] ?? ''), url: String(data['url']) } : undefined;
    } catch {
      return undefined;
    }
  }

  /** Names the repository entry whose binary the gateway's last send used. */
  private async findSentEntry(): Promise<void> {
    const f = this.file();
    if (f.source?.kind !== 'sent') {
      return;
    }
    const id = /\/inventory\/binaries\/(\d+)/.exec(f.source.url)?.[1];
    if (!id) {
      return;
    }
    try {
      const { data } = await this.inventory.list({
        query: `$filter=(type eq 'c8y_ConfigurationDump' and configurationType eq '${f.file.type}' and url eq '*binaries/${id}')`,
        pageSize: 1,
      });
      const entry = data[0];
      if (entry && this.file().file.type === f.file.type) {
        this.sentEntry.set(String(entry['name'] ?? ''));
      }
    } catch {
      // No source line.
    }
  }
}

/** The URL of the file Cumulocity sent last, when the pane shows it. */
function sentUrlOf(f: GatewayFile): string | undefined {
  return f.source?.kind === 'sent' ? f.source.url : undefined;
}
