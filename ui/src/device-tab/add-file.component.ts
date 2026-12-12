import { Component, computed, inject, signal } from '@angular/core';
import { EventBinaryService, IManagedObject, InventoryService, OperationService } from '@c8y/client';
import { AlertService, CoreModule } from '@c8y/ngx-components';
import { RepositoryService, SharedRepositoryModule } from '@c8y/ngx-components/repository/shared';
import { BsModalRef, BsModalService } from 'ngx-bootstrap/modal';

import { PROTOCOL_IDS, emitToml, newConfig, protocolInfo, type ProtocolId } from '../generated/config-builder';
import { ConnectorOperationsService, RegistrationCancelled } from '../shared/connector-operations.service';
import { newLibrary } from '../shared/form-model';
import { type FileKind, type ManagedFile, entriesOfKind, fileOfType, managedFile } from '../shared/naming';
import { managedEntriesQuery } from '../shared/queries';
import { followFileName, serviceNameOf } from '../shared/service-name';
import { emitLibraryToml } from '../shared/toml-write';
import { ConfirmInstallComponent } from './confirm-install.component';

type Start = 'example' | 'entry' | 'upload' | 'copy' | 'gateway';

/** Where a new file's content came from, when it is a repository entry. */
export interface EntrySource {
  entryId: string;
  name: string;
}

/**
 * Add file on a gateway's OT connectors tab: the kind, the name, the protocol, and what to start
 * from. Create adds the file as an unsent change; nothing changes on the gateway until Install.
 * *On the gateway* declares a file that is already there and reads it instead.
 *
 * With `fixed`, it gives content to a managed file that is missing on the gateway.
 */
@Component({
  selector: 'tdot-add-file',
  imports: [CoreModule, SharedRepositoryModule],
  providers: [ConnectorOperationsService],
  template: `
    <div class="modal-header dialog-header">
      <i c8yIcon="plus-circle"></i>
      <h4 class="modal-title">{{ fixed ? fixed.name + '.toml' : ('Add file' | translate) }}</h4>
    </div>
    <div class="modal-body">
      @if (!fixed) {
        <c8y-form-group>
          <label>{{ 'Kind' | translate }}</label>
          <div class="d-flex gap-16">
            <label class="c8y-radio">
              <input type="radio" name="kind" [checked]="kind() === 'connector'" (change)="setKind('connector')" />
              <span></span><span>{{ 'Connector file' | translate }}</span>
            </label>
            <label class="c8y-radio">
              <input type="radio" name="kind" [checked]="kind() === 'library'" (change)="setKind('library')" />
              <span></span><span>{{ 'Point library' | translate }}</span>
            </label>
          </div>
        </c8y-form-group>
        <div class="row">
          <div class="col-sm-7">
            <c8y-form-group [status]="nameError() ? 'error' : ''">
              <label for="tdot-add-name">{{ 'Name' | translate }}</label>
              <div class="input-group">
                <input id="tdot-add-name" class="form-control" [ngModel]="name()" (ngModelChange)="name.set($event)" [placeholder]="('e.g.' | translate) + ' line2-press'" />
                <span class="input-group-addon">.toml</span>
              </div>
              <c8y-messages [helpMessage]="nameError() ? '' : (file()?.path ?? '')">
                @if (nameError(); as e) {
                  <c8y-message>{{ e }}</c8y-message>
                }
              </c8y-messages>
            </c8y-form-group>
          </div>
          <div class="col-sm-5">
            <c8y-form-group>
              <label for="tdot-add-protocol">{{ 'Protocol' | translate }}</label>
              <div class="c8y-select-wrapper">
                <select id="tdot-add-protocol" class="form-control" [ngModel]="protocol()" (ngModelChange)="setProtocol($event)">
                  @for (p of protocols; track p) {
                    <option [ngValue]="p">{{ protocolLabel(p) }}</option>
                  }
                </select>
              </div>
            </c8y-form-group>
          </div>
        </div>
      }

      <c8y-form-group>
        <label>{{ 'Start from' | translate }}</label>
        @for (s of starts(); track s.id) {
          <div class="m-b-8">
            <label class="c8y-radio">
              <input type="radio" name="start" [checked]="start() === s.id" (change)="chooseStart(s.id)" />
              <span></span><span>{{ s.label | translate }}</span>
            </label>
            @if (start() === s.id) {
              <div class="p-l-24 p-t-4">
                @switch (s.id) {
                  @case ('entry') {
                    <div class="c8y-select-wrapper">
                      <select class="form-control" [ngModel]="entryId()" (ngModelChange)="entryId.set($event)" [attr.aria-label]="'Repository entry' | translate">
                        @for (e of entries(); track e.id) {
                          <option [ngValue]="e.id">{{ e['name'] }}{{ e['deviceType'] ? ' (' + e['deviceType'] + ')' : '' }}</option>
                        } @empty {
                          <option [ngValue]="undefined" disabled>{{ 'No repository entry' | translate }}</option>
                        }
                      </select>
                    </div>
                  }
                  @case ('upload') {
                    <input type="file" accept=".toml,text/plain" class="form-control" (change)="onUpload($any($event.target))" />
                  }
                  @case ('copy') {
                    <div class="d-flex gap-8">
                      <input class="form-control" style="flex: 1 1 0" [ngModel]="gatewayTerm()" (ngModelChange)="findGateways($event)" [placeholder]="'Gateway name' | translate" [attr.aria-label]="'Gateway name' | translate" />
                      <div class="c8y-select-wrapper" style="flex: 1 1 0">
                        <select class="form-control" [ngModel]="otherGatewayId()" (ngModelChange)="pickGateway($event)" [attr.aria-label]="'Gateway' | translate">
                          @for (g of gateways(); track g.id) {
                            <option [ngValue]="g.id">{{ g['name'] }}</option>
                          }
                        </select>
                      </div>
                    </div>
                    <div class="c8y-select-wrapper m-t-8">
                      <select class="form-control" [ngModel]="copyType()" (ngModelChange)="copyType.set($event)" [attr.aria-label]="'File' | translate">
                        @for (t of copyTypes(); track t.type) {
                          <option [ngValue]="t.type">{{ t.name }}.toml</option>
                        } @empty {
                          <option [ngValue]="undefined" disabled>{{ 'No file read' | translate }}</option>
                        }
                      </select>
                    </div>
                  }
                }
              </div>
            }
          </div>
        }
      </c8y-form-group>

      @if (file(); as f) {
        @if (!fixed) {
          <div class="alert alert-info m-b-0" role="status">
            @if (start() === 'gateway') {
              {{ 'Declares' | translate }} {{ f.type }} {{ 'and reads the file.' | translate }}
            } @else {
              {{ f.type }} {{ 'is new on this gateway. Install declares it first.' | translate }}
            }
          </div>
        }
      }
    </div>
    <div class="modal-footer">
      <button class="btn btn-default" type="button" (click)="ref.hide()">{{ 'Cancel' | translate }}</button>
      <button class="btn btn-primary" type="button" [class.btn-pending]="busy()" [disabled]="!canCreate() || busy()" (click)="create()">
        {{ (start() === 'gateway' ? 'Declare' : 'Create') | translate }}
      </button>
    </div>
  `,
})
export class AddFileComponent {
  readonly ref = inject(BsModalRef);
  private readonly bsModal = inject(BsModalService);
  private readonly ops = inject(ConnectorOperationsService);
  private readonly inventory = inject(InventoryService);
  private readonly operations = inject(OperationService);
  private readonly repository = inject(RepositoryService);
  private readonly eventBinaries = inject(EventBinaryService);
  private readonly alert = inject(AlertService);

  /** The gateway. */
  device = { id: '' } as IManagedObject;
  /** The types the gateway manages, and new files not installed yet. */
  existing: string[] = [];
  /** A managed file missing on the gateway, to give content to. */
  fixed?: ManagedFile;
  /** A file to add, with its content. */
  onCreated: (text: string, source?: EntrySource, file?: ManagedFile) => void = () => undefined;
  /** A file declared *On the gateway*. */
  onDeclared: (file: ManagedFile) => void = () => undefined;

  readonly protocols = PROTOCOL_IDS;
  readonly kind = signal<FileKind>('connector');
  readonly name = signal('');
  readonly protocol = signal<ProtocolId>('opcua');
  readonly start = signal<Start>('example');
  readonly busy = signal(false);
  readonly entries = signal<IManagedObject[]>([]);
  readonly entryId = signal<string | undefined>(undefined);
  readonly uploaded = signal<string | undefined>(undefined);
  readonly gatewayTerm = signal('');
  readonly gateways = signal<IManagedObject[]>([]);
  readonly otherGatewayId = signal<string | undefined>(undefined);
  readonly copyTypes = signal<{ type: string; name: string; eventId: string }[]>([]);
  readonly copyType = signal<string | undefined>(undefined);

  readonly file = computed<ManagedFile | undefined>(() => this.fixed ?? managedFile(this.kind(), this.name(), this.protocol()));
  readonly nameError = computed(() => {
    if (this.fixed || !this.name().trim()) {
      return undefined;
    }
    const file = this.file();
    if (!file) {
      return 'Letters, digits, ".", "_" and "-", starting with a letter or digit.';
    }
    return this.existing.includes(file.type) ? `Already managed: ${file.name}.toml` : undefined;
  });
  readonly starts = computed(() => {
    const kindOf = this.fixed?.kind ?? this.kind();
    const protocol = this.fixed?.protocol ?? this.protocol();
    const all: { id: Start; label: string }[] = [
      { id: 'example', label: `${this.protocolLabel(kindOf === 'library' ? protocol : this.protocol())} example` },
      { id: 'entry', label: 'Repository entry' },
      { id: 'upload', label: 'Upload a file' },
      { id: 'copy', label: 'Copy from another gateway' },
      { id: 'gateway', label: 'On the gateway' },
    ];
    return this.fixed ? all.filter(s => s.id !== 'gateway') : all;
  });
  readonly canCreate = computed(() => {
    if (!this.file() || this.nameError()) {
      return false;
    }
    switch (this.start()) {
      case 'entry':
        return !!this.entryId();
      case 'upload':
        return this.uploaded() !== undefined;
      case 'copy':
        return !!this.copyType();
      default:
        return true;
    }
  });

  constructor() {
    queueMicrotask(() => {
      if (this.fixed) {
        this.kind.set(this.fixed.kind);
        if (this.fixed.protocol && (PROTOCOL_IDS as readonly string[]).includes(this.fixed.protocol)) {
          this.protocol.set(this.fixed.protocol as ProtocolId);
        }
      }
      void this.loadEntries();
    });
  }

  setKind(kind: FileKind): void {
    this.kind.set(kind);
    void this.loadEntries();
    void this.loadCopyTypes();
  }

  /** The protocol's name, such as OPC UA, or its id when it has none. */
  protocolLabel(protocol: string | undefined): string {
    return (protocol && protocolInfo(protocol)?.label) || protocol || '';
  }

  setProtocol(protocol: ProtocolId): void {
    this.protocol.set(protocol);
    if (this.kind() === 'library') {
      void this.loadEntries();
      void this.loadCopyTypes();
    }
  }

  async onUpload(input: HTMLInputElement): Promise<void> {
    const picked = input.files?.[0];
    this.uploaded.set(picked ? await picked.text() : undefined);
    if (picked && !this.name().trim()) {
      this.name.set(picked.name.replace(/\.toml$/i, ''));
    }
  }

  chooseStart(start: Start): void {
    this.start.set(start);
    if (start === 'copy' && !this.gateways().length) {
      void this.findGateways(this.gatewayTerm());
    }
  }

  /** Gateways whose name contains the term; an empty term lists the first ones. */
  async findGateways(term: string): Promise<void> {
    this.gatewayTerm.set(term);
    if (term.trim().length === 1) {
      return;
    }
    try {
      const found = (await this.ops.findGateways(term.trim())).filter(g => String(g.id) !== String(this.device.id));
      if (this.gatewayTerm() !== term) {
        return;
      }
      this.gateways.set(found);
      if (!found.some(g => String(g.id) === this.otherGatewayId())) {
        await this.pickGateway(found.length ? String(found[0].id) : undefined);
      }
    } catch (e) {
      this.alert.addServerFailure(e);
    }
  }

  async pickGateway(id: string | undefined): Promise<void> {
    this.otherGatewayId.set(id);
    await this.loadCopyTypes();
  }

  async create(): Promise<void> {
    const file = this.file();
    if (!file) {
      return;
    }
    this.busy.set(true);
    try {
      if (this.start() === 'gateway') {
        await this.declareOnGateway(file);
        return;
      }
      const content = await this.content(file);
      if (content === undefined) {
        return;
      }
      this.onCreated(content.text, content.source, file);
      this.ref.hide();
    } catch (e) {
      this.alert.addServerFailure(e);
    } finally {
      this.busy.set(false);
    }
  }

  /** The new file's text, and the entry it came from; a copy's service name follows the new name. */
  private async content(file: ManagedFile): Promise<{ text: string; source?: EntrySource } | undefined> {
    const follow = (text: string, from?: string) =>
      file.kind === 'connector' ? (followFileName(text, file.name, from ? serviceNameOf(from) : undefined)?.text ?? text) : text;
    switch (this.start()) {
      case 'example': {
        const protocol = (file.protocol ?? this.protocol()) as ProtocolId;
        return { text: file.kind === 'library' ? emitLibraryToml(newLibrary(protocol)) : follow(emitToml(newConfig(protocol))) };
      }
      case 'entry': {
        const entry = this.entries().find(e => String(e.id) === String(this.entryId()));
        if (!entry) return undefined;
        const text = await this.ops.entryText(entry);
        return { text: follow(text, fileOfType(entry['configurationType'])?.name), source: { entryId: String(entry.id), name: String(entry['name'] ?? '') } };
      }
      case 'upload':
        return this.uploaded() === undefined ? undefined : { text: this.uploaded()! };
      case 'copy': {
        const picked = this.copyTypes().find(t => t.type === this.copyType());
        if (!picked) return undefined;
        const response = await this.eventBinaries.download(picked.eventId);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return { text: follow(await response.text(), picked.name) };
      }
      default:
        return undefined;
    }
  }

  /** Declares a file that is already on the gateway, and asks for a snapshot of it. */
  private async declareOnGateway(file: ManagedFile): Promise<void> {
    const confirm = (block: string) =>
      new Promise<boolean>(resolve => {
        const ref = this.bsModal.show(ConfirmInstallComponent, {
          initialState: { action: 'Declare', fileName: `${file.name}.toml`, question: { block, warnings: [], measurementChanges: [] }, answer: resolve },
          class: 'modal-lg',
          ignoreBackdropClick: true,
        });
        ref.onHidden?.subscribe(() => resolve(false));
      });
    try {
      this.device = await this.ops.register(this.device, [file], confirm, () => undefined);
    } catch (e) {
      if (e instanceof RegistrationCancelled) return;
      throw e;
    }
    await this.operations.create(this.repository.getUploadConfigurationFileOperation(this.device, file.type));
    this.onDeclared(file);
    this.ref.hide();
  }

  /** Repository entries of the kind (and a library's protocol), for the gateway's device type or none. */
  private async loadEntries(): Promise<void> {
    try {
      const { data } = await this.inventory.list({ query: managedEntriesQuery(), pageSize: 2000 });
      const file = this.file();
      const kind = this.fixed?.kind ?? this.kind();
      const deviceType = this.device['type'];
      const fit = entriesOfKind(data as (IManagedObject & { configurationType?: string })[], kind)
        .filter(e => !e['deviceType'] || e['deviceType'] === deviceType)
        .filter(e => kind !== 'library' || fileOfType(e['configurationType'])?.protocol === (file?.protocol ?? this.protocol()));
      this.entries.set(fit);
      this.entryId.set(fit[0] ? String(fit[0].id) : undefined);
    } catch {
      this.entries.set([]);
    }
  }

  /** The other gateway's files of the kind that have a snapshot. Nothing is requested from it. */
  private async loadCopyTypes(): Promise<void> {
    const id = this.otherGatewayId();
    const gateway = this.gateways().find(g => String(g.id) === id);
    if (!gateway) {
      this.copyTypes.set([]);
      return;
    }
    const kind = this.fixed?.kind ?? this.kind();
    const protocol = this.fixed?.protocol ?? this.protocol();
    const types: unknown = gateway['c8y_SupportedConfigurations'];
    const files = (Array.isArray(types) ? types : [])
      .map(t => fileOfType(String(t)))
      .filter((f): f is ManagedFile => !!f && f.kind === kind && (kind !== 'library' || f.protocol === protocol));
    const withSnapshot = await Promise.all(
      files.map(async f => {
        const event = await this.repository.getLatestConfigurationEvent(gateway.id, f.type).catch(() => undefined);
        return event ? { type: f.type, name: f.name, eventId: String(event.id) } : undefined;
      })
    );
    const found = withSnapshot.filter((t): t is { type: string; name: string; eventId: string } => !!t);
    if (this.otherGatewayId() === id) {
      this.copyTypes.set(found);
      this.copyType.set(found[0]?.type);
    }
  }
}
