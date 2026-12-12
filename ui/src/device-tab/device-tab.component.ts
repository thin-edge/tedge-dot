import { Component, OnInit, computed, effect, inject, signal, untracked } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { IManagedObject } from '@c8y/client';
import { AlertService, CoreModule } from '@c8y/ngx-components';
import { SharedRepositoryModule } from '@c8y/ngx-components/repository/shared';
import { BsModalService } from 'ngx-bootstrap/modal';

import { NamespacesCardComponent } from '../namespaces/namespaces-card.component';
import { ConnectorOperationsService } from '../shared/connector-operations.service';
import type { GatewayFile } from '../shared/gateway-files';
import type { ManagedFile } from '../shared/naming';
import { PendingFileService } from '../shared/pending-file.service';
import { AddFileComponent, type EntrySource } from './add-file.component';
import { FilePaneComponent } from './file-pane.component';
import { GatewayFilesService } from './gateway-files.service';
import { statusLabel } from './labels';

/**
 * The OT connectors tab of a thin-edge.io gateway: the connector files and point libraries the
 * gateway manages, each with its status, and the selected one in an editor pane beside the list,
 * the way Device Management's Configuration tab shows a device's files. Changes stay drafts until
 * Install puts them on the gateway; Add file starts a new one.
 */
@Component({
  selector: 'tdot-device-tab',
  imports: [CoreModule, SharedRepositoryModule, NamespacesCardComponent, FilePaneComponent],
  providers: [ConnectorOperationsService, GatewayFilesService],
  template: `
    <c8y-action-bar-item [placement]="'right'">
      <button class="btn btn-link" type="button" (click)="add()">
        <i c8yIcon="plus-circle"></i>
        {{ 'Add file' | translate }}
      </button>
    </c8y-action-bar-item>
    <c8y-action-bar-item [placement]="'right'">
      <button class="btn btn-link" type="button" (click)="reload()">
        <i c8yIcon="refresh" [class.icon-spin]="reloading()"></i>
        {{ 'Reload' | translate }}
      </button>
    </c8y-action-bar-item>

    <div class="card m-b-16 tdot-files">
      <div class="card--grid grid__col--4-8--md m-b-0 fit-h">
        <div class="card--grid__inner-scroll bg-level-1">
          <div class="p-l-16 p-r-16 p-t-8">
            <h5 class="legend form-block"><span>{{ 'Files' | translate }} {{ files.files().length }}</span></h5>
          </div>
          @if (!files.loaded()) {
            <c8y-loading></c8y-loading>
          } @else if (!files.files().length) {
            <c8y-ui-empty-state [icon]="'plug'" [title]="'No connector files' | translate" [horizontal]="true">
              <button class="btn btn-default btn-sm m-t-8" type="button" (click)="add()">{{ 'Add file' | translate }}</button>
            </c8y-ui-empty-state>
          }
          @for (group of groups(); track group.label) {
            @if (group.files.length) {
              <p class="text-label-small text-muted p-l-16 p-t-8 m-b-4">{{ group.label | translate }}</p>
              <c8y-list-group>
                @for (f of group.files; track f.file.type) {
                  <c8y-li [active]="f.file.type === selected()" (click)="selected.set(f.file.type)" class="pointer">
                    <c8y-li-icon [icon]="group.icon" [status]="f.status.kind === 'failed' || f.status.kind === 'missing' ? 'status warning' : undefined"></c8y-li-icon>
                    <c8y-li-body>
                      <div class="text-truncate" [class.text-bold]="f.changes > 0">{{ f.file.name }}.toml</div>
                      <div class="small text-muted text-truncate">
                        @if (protocolOf(f); as p) {
                          {{ p }} ·
                        }
                        {{ listStatus(f) }}
                      </div>
                    </c8y-li-body>
                  </c8y-li>
                }
              </c8y-list-group>
            }
          }
        </div>
        <div class="card--grid__inner-scroll d-flex d-col bg-component min-height-0 tdot-pane-col">
          @if (selectedFile(); as f) {
            <tdot-file-pane class="flex-grow min-height-0" [file]="f" [handedNote]="notes()[f.file.type]" (removed)="selected.set(undefined)" />
          } @else if (files.loaded() && files.files().length) {
            <c8y-ui-empty-state [icon]="'file-text'" [title]="'No file selected' | translate" [horizontal]="true"></c8y-ui-empty-state>
          }
        </div>
      </div>
    </div>
    @if (device().id) {
      <tdot-namespaces-card [gateway]="device()" />
    }
  `,
  styles: [
    `
      .tdot-files {
        height: max(560px, calc(100vh - 200px));
      }
      .tdot-pane-col {
        overflow: hidden;
      }
    `,
  ],
})
export class DeviceTabComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly bsModal = inject(BsModalService);
  private readonly pending = inject(PendingFileService);
  private readonly alert = inject(AlertService);
  readonly files = inject(GatewayFilesService);

  readonly device = this.files.device;
  readonly selected = signal<string | undefined>(undefined);
  readonly reloading = signal(false);
  /** Notes about handed changes, such as points from a namespace scan, by type. */
  readonly notes = signal<Record<string, string | undefined>>({});

  readonly groups = computed(() => [
    { label: 'Connector files', icon: 'plug', files: this.files.files().filter(f => f.file.kind === 'connector') },
    { label: 'Point libraries', icon: 'list', files: this.files.files().filter(f => f.file.kind === 'library') },
  ]);
  readonly selectedFile = computed(() => this.files.files().find(f => f.file.type === this.selected()));

  constructor() {
    // The first file is selected until the user picks one; a file that went away hands over.
    effect(() => {
      const files = this.files.files();
      const selected = untracked(() => this.selected());
      if (files.length && (!selected || !files.some(f => f.file.type === selected)) && this.files.loaded()) {
        untracked(() => this.selected.set(files[0].file.type));
      }
    });
    // A note goes with its change.
    effect(() => {
      const drafts = this.files.drafts();
      const notes = untracked(() => this.notes());
      if (Object.keys(notes).some(type => !drafts.has(type))) {
        untracked(() => this.notes.set(Object.fromEntries(Object.entries(notes).filter(([type]) => drafts.has(type)))));
      }
    });
  }

  ngOnInit(): void {
    const device: IManagedObject = this.route.snapshot.parent?.data['contextData'];
    const type = this.route.snapshot.queryParamMap.get('file') ?? undefined;
    if (type) {
      this.selected.set(type);
    }
    this.files.start(device);
    if (type) {
      void this.takeHanded(type);
    }
  }

  async reload(): Promise<void> {
    this.reloading.set(true);
    try {
      await this.files.reload();
    } catch (e) {
      this.alert.addServerFailure(e);
    } finally {
      this.reloading.set(false);
    }
  }

  add(): void {
    this.bsModal.show(AddFileComponent, {
      initialState: {
        device: this.device(),
        existing: this.files.files().map(f => f.file.type),
        onCreated: (text: string, source?: EntrySource, file?: ManagedFile) => {
          if (!file) return;
          this.files.saveDraft(file.type, { text, base: '', started: new Date().toISOString(), kind: file.kind, protocol: file.protocol, isNew: true, source });
          this.selected.set(file.type);
        },
        onDeclared: (file: ManagedFile) => {
          this.selected.set(file.type);
          void this.files.reload();
        },
      },
      class: 'modal-lg',
      ignoreBackdropClick: true,
    });
  }

  protocolOf(f: GatewayFile): string | undefined {
    if (f.file.kind === 'library') {
      return f.file.protocol;
    }
    const text = f.draft?.text ?? this.files.textOf(f.source);
    return text ? /^\s*protocol\s*=\s*["']([^"']+)["']/m.exec(text)?.[1] : undefined;
  }

  listStatus(f: GatewayFile): string {
    return f.changes > 0 && f.status.kind !== 'installing' ? `${f.changes} ${f.changes === 1 ? 'change' : 'changes'}` : statusLabel(f.status);
  }

  /** Points from a namespace scan come back as a change to the file of `type`. */
  private async takeHanded(type: string): Promise<void> {
    const handed = this.pending.takeForTab(type);
    if (!handed) {
      return;
    }
    // The change starts from the draft's base, else from the gateway's content.
    for (let i = 0; i < 50 && !this.files.loaded(); i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    const file = this.files.files().find(f => f.file.type === type);
    const draft = this.files.draft(type);
    const base = draft?.base ?? (file?.source ? ((await this.files.loadText(file.source)) ?? '') : '');
    this.files.saveDraft(type, {
      text: handed.text,
      base,
      started: draft?.started ?? new Date().toISOString(),
      kind: handed.kind,
      protocol: file?.file.protocol,
      isNew: draft?.isNew,
      source: draft?.source,
      uploaded: draft?.uploaded,
    });
    if (handed.note) {
      this.notes.update(n => ({ ...n, [type]: handed.note }));
    }
  }
}
