import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  EventBinaryService,
  EventService,
  IEvent,
  IManagedObject,
  IOperation,
  InventoryBinaryService,
  InventoryService,
  OperationService,
} from '@c8y/client';
import { AppStateService, OperationRealtimeService } from '@c8y/ngx-components';
import { RepositoryService } from '@c8y/ngx-components/repository/shared';

import { parseToml } from '../generated/config-builder';
import { ConnectorOperationsService, type Progress } from '../shared/connector-operations.service';
import { type Draft, DraftStore } from '../shared/drafts';
import { type ConfigOp, type ContentSource, type GatewayFile, type Snapshot, gatewayFiles, lastSend } from '../shared/gateway-files';
import type { InstallSteps, LibraryToSend } from '../shared/install-flow';
import { type KnownLibrary, LibraryCatalog, referencedLibraryFiles } from '../shared/libraries';
import { type ManagedFile, REGISTRATION_TYPE, fileOfType, isConnectorType, isLibraryType } from '../shared/naming';
import { INSTALL_BINARY_TYPE, type SendRecord, binaryIdOf, uploadsToDelete } from '../shared/uploads';

/** A snapshot of a file, for the History view. */
export interface HistoryEntry {
  id: string;
  time: string;
}

/** How far back a finished send still gets its uploads cleaned up when the tab sees it. */
const CLEAN_UP_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The files a gateway manages, as its OT connectors tab shows them: the gateway, its newest
 * configuration operations and snapshots, the user's unsent drafts, and the files' contents, kept
 * current from the gateway's operations. Provided by the tab, one per gateway.
 */
@Injectable()
export class GatewayFilesService {
  private readonly inventory = inject(InventoryService);
  private readonly operationService = inject(OperationService);
  private readonly events = inject(EventService);
  private readonly eventBinaries = inject(EventBinaryService);
  private readonly binaries = inject(InventoryBinaryService);
  private readonly repository = inject(RepositoryService);
  private readonly ops = inject(ConnectorOperationsService);
  private readonly realtime = inject(OperationRealtimeService, { optional: true });
  private readonly appState = inject(AppStateService);
  private readonly destroyRef = inject(DestroyRef);

  readonly device = signal<IManagedObject>({ id: '' } as IManagedObject);
  readonly operations = signal<ConfigOp[]>([]);
  readonly snapshots = signal<ReadonlyMap<string, Snapshot>>(new Map());
  readonly drafts = signal<ReadonlyMap<string, Draft>>(new Map());
  /** For a type whose newest snapshot is newer than its last send: whether both hold the same text. */
  readonly sameAsSent = signal<ReadonlyMap<string, boolean>>(new Map());
  /** Loaded texts, by content key (see keyOf). */
  readonly texts = signal<ReadonlyMap<string, string>>(new Map());
  /** The repository's and the packaged libraries. */
  private readonly baseCatalog = signal<LibraryCatalog | undefined>(undefined);
  readonly loaded = signal(false);

  readonly files = computed<GatewayFile[]>(() =>
    gatewayFiles({
      device: this.device(),
      operations: this.operations(),
      snapshots: this.snapshots(),
      drafts: this.drafts(),
      sameAsSent: this.sameAsSent(),
    })
  );

  /** The libraries a file on this gateway may reference: the catalog plus the gateway's own. */
  readonly catalog = computed<LibraryCatalog | undefined>(() => {
    const base = this.baseCatalog();
    if (!base) {
      return undefined;
    }
    const own: KnownLibrary[] = [];
    for (const f of this.files()) {
      if (f.file.kind !== 'library' || !f.source || f.status.kind === 'new') {
        continue;
      }
      const text = this.textOf(f.source);
      let config;
      try {
        config = text === undefined ? undefined : parseToml(text);
      } catch {
        config = undefined;
      }
      own.push({ protocol: f.file.protocol!, name: f.file.name, source: 'gateway', config });
    }
    return base.with(own);
  });

  private store?: DraftStore;
  private readonly cleaned = new Set<string>();
  /** Snapshot and send pairs already compared, as `<type> <snapshot id> <send url>`. */
  private readonly compared = new Set<string>();
  private loadingTexts = new Map<string, Promise<string | undefined>>();

  /** Starts with `device` and follows its operations until the tab goes away. */
  start(device: IManagedObject): void {
    this.device.set(device);
    const tenant = this.appState.currentTenant.value?.name ?? '';
    const user = this.appState.currentUser.value?.userName ?? '';
    this.store = new DraftStore(localStorage, { tenant, user });
    this.drafts.set(this.store.all(String(device.id)));
    this.realtime
      ?.onAll$(device.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ data }) => void this.onOperation(data as IOperation));
    void this.ops.catalog().then(
      catalog => this.baseCatalog.set(catalog),
      () => this.baseCatalog.set(new LibraryCatalog([]))
    );
    void this.reload();
  }

  /** Reads the gateway, its operations and its snapshots again. */
  async reload(): Promise<void> {
    const deviceId = this.device().id;
    const [{ data: device }, operations] = await Promise.all([this.inventory.detail(deviceId), this.loadOperations()]);
    this.device.set(device);
    this.operations.set(operations);
    const types = this.managedTypes(device);
    const snapshots = new Map<string, Snapshot>();
    await Promise.all(
      types.map(async type => {
        const event = await this.repository.getLatestConfigurationEvent(deviceId, type).catch(() => undefined);
        if (event) {
          snapshots.set(type, { id: String(event.id), time: String(event['time'] ?? event['creationTime'] ?? '') });
        }
      })
    );
    this.snapshots.set(snapshots);
    this.loaded.set(true);
    void this.loadAllTexts();
    void this.cleanUpRecent();
  }

  /** The text behind a content source, if loaded. */
  textOf(source: ContentSource | undefined): string | undefined {
    return source ? this.texts().get(keyOf(source)) : undefined;
  }

  /** Loads the text behind a content source. */
  loadText(source: ContentSource): Promise<string | undefined> {
    const key = keyOf(source);
    const known = this.texts().get(key);
    if (known !== undefined) {
      return Promise.resolve(known);
    }
    let loading = this.loadingTexts.get(key);
    if (!loading) {
      loading = this.download(source).then(
        text => {
          this.texts.update(m => new Map(m).set(key, text));
          return text;
        },
        () => undefined
      );
      this.loadingTexts.set(key, loading);
      void loading.finally(() => this.loadingTexts.delete(key));
    }
    return loading;
  }

  /** The text of a snapshot event, for History. */
  snapshotText(id: string): Promise<string | undefined> {
    return this.loadText({ kind: 'snapshot', id, time: '' });
  }

  /** The file's snapshots on this gateway, newest first. */
  async history(type: string): Promise<HistoryEntry[]> {
    const { data } = await this.events.list({ source: this.device().id, type, pageSize: 50 });
    return (data as IEvent[])
      .map(e => ({ id: String(e.id), time: String(e.time ?? e['creationTime'] ?? '') }))
      .sort((a, b) => b.time.localeCompare(a.time));
  }

  /** Asks the gateway for a snapshot of `file`; resolves with the operation id. */
  async requestSnapshot(file: ManagedFile): Promise<string> {
    const request = this.repository.getUploadConfigurationFileOperation(this.device(), file.type);
    const { data } = await this.operationService.create(request);
    this.upsert(data as ConfigOp);
    return String(data.id);
  }

  draft(type: string): Draft | undefined {
    return this.drafts().get(type);
  }

  saveDraft(type: string, draft: Draft): void {
    this.store?.set(String(this.device().id), type, draft);
    this.drafts.set(this.store?.all(String(this.device().id)) ?? new Map());
  }

  dropDraft(type: string): void {
    this.store?.drop(String(this.device().id), type);
    this.drafts.set(this.store?.all(String(this.device().id)) ?? new Map());
  }

  /** The newest content of the gateway's other connector files, for the checks against them. */
  async otherConnectorFiles(except: string): Promise<{ name: string; text: string }[]> {
    const others = this.files().filter(f => f.file.kind === 'connector' && f.file.type !== except && f.source && f.status.kind !== 'new');
    const texts = await Promise.all(others.map(f => this.loadText(f.source!)));
    return others.flatMap((f, i) => (texts[i] === undefined ? [] : [{ name: f.file.name, text: texts[i]! }]));
  }

  /** The platform calls of an install on this gateway; `confirm` asks the user. */
  installSteps(confirm: InstallSteps['confirm'], progress: Progress): InstallSteps {
    return {
      missingTypes: async types => {
        const { data } = await this.inventory.detail(this.device().id);
        this.device.set(data);
        return types.filter(type => !this.ops.offers(data, type));
      },
      missingLibraries: text => this.missingLibraries(text),
      declare: async (files, confirmBlock) => {
        const device = await this.ops.register(this.device(), files, confirmBlock, progress);
        this.device.set(device);
      },
      confirm,
      upload: async (file, text) => {
        const name = `${file.name}.toml`;
        const { data } = await this.binaries.create(new File([text], name, { type: 'text/plain' }), { name, type: INSTALL_BINARY_TYPE });
        return String(data.self);
      },
      send: async (file, url, name) => {
        const operation = this.repository.getDownloadConfigurationFileOperation(this.device(), file.type, {
          name,
          time: new Date().toISOString(),
          binaryUrl: url,
        });
        const { data } = await this.operationService.create(operation);
        this.upsert(data as ConfigOp);
        return String(data.id);
      },
      operation: async id => {
        const { data } = await this.operationService.detail(id);
        this.upsert(data as ConfigOp);
        return { status: data.status === undefined ? undefined : String(data.status), failureReason: data['failureReason'] };
      },
      requestSnapshot: file => this.requestSnapshot(file),
      cleanUp: file => this.cleanUp(file.type),
    };
  }

  /** Deletes the uploads the sends of `type` no longer need (see uploads.ts). */
  async cleanUp(type: string): Promise<void> {
    const sends: SendRecord[] = (await this.loadOperations('c8y_DownloadConfigFile'))
      .filter(op => op.c8y_DownloadConfigFile?.type === type && op.id)
      .map(op => ({ id: String(op.id), creationTime: op.creationTime ?? '', status: op.status ?? '', url: op.c8y_DownloadConfigFile?.url }));
    const candidates = uploadsToDelete(sends, new Set(sends.map(s => binaryIdOf(s.url)).filter((id): id is string => !!id)));
    const installBinaries = new Set<string>();
    await Promise.all(
      candidates.map(async id => {
        try {
          const { data } = await this.inventory.detail(id);
          if (data.type === INSTALL_BINARY_TYPE) {
            installBinaries.add(id);
          }
        } catch {
          // Already gone, or not readable: nothing to delete.
        }
      })
    );
    for (const id of uploadsToDelete(sends, installBinaries)) {
      await this.binaries.delete(id).catch(() => undefined);
    }
  }

  private async missingLibraries(text: string): Promise<LibraryToSend[]> {
    let config;
    try {
      config = parseToml(text);
    } catch {
      return [];
    }
    const entries = await this.ops.libraryEntries();
    const byType = new Map(entries.map(e => [String(e['configurationType']), e]));
    return referencedLibraryFiles(config, byType.keys())
      .filter(file => !this.ops.offers(this.device(), file.type))
      .map(file => {
        const entry = byType.get(file.type)!;
        return { file, entry: { id: String(entry.id), name: String(entry['name'] ?? file.name), url: String(entry['url']) } };
      });
  }

  /** The gateway's newest configuration operations: 50 of each fragment, as the API can't filter by type. */
  private async loadOperations(only?: 'c8y_UploadConfigFile' | 'c8y_DownloadConfigFile'): Promise<ConfigOp[]> {
    const deviceId = this.device().id;
    const newest = (fragmentType: string) =>
      this.operationService
        .list({ deviceId, fragmentType, dateFrom: '1970-01-01T00:00:00.000Z', revert: true, pageSize: 50 })
        .then(r => r.data as ConfigOp[]);
    const fragments = only ? [only] : ['c8y_UploadConfigFile', 'c8y_DownloadConfigFile'];
    return (await Promise.all(fragments.map(newest))).flat();
  }

  private managedTypes(device: IManagedObject): string[] {
    const types: unknown = device['c8y_SupportedConfigurations'];
    return Array.isArray(types) ? types.filter(t => isConnectorType(t) || isLibraryType(t)) : [];
  }

  /** An operation of the gateway changed: update the list, and what it changes. */
  private async onOperation(operation: IOperation): Promise<void> {
    const op = operation as ConfigOp;
    if (!op.c8y_UploadConfigFile && !op.c8y_DownloadConfigFile) {
      return;
    }
    this.upsert(op);
    const type = op.c8y_UploadConfigFile?.type ?? op.c8y_DownloadConfigFile?.type;
    if (op.status !== 'SUCCESSFUL' && op.status !== 'FAILED') {
      return;
    }
    if (type === REGISTRATION_TYPE) {
      // A new list of managed files changes the gateway's types.
      const { data } = await this.inventory.detail(this.device().id);
      this.device.set(data);
      return;
    }
    if (!type || !fileOfType(type)) {
      return;
    }
    if (op.c8y_UploadConfigFile && op.status === 'SUCCESSFUL') {
      const event = await this.repository.getLatestConfigurationEvent(this.device().id, type).catch(() => undefined);
      if (event) {
        this.snapshots.update(m => new Map(m).set(type, { id: String(event.id), time: String(event['time'] ?? event['creationTime'] ?? '') }));
      }
    }
    if (op.c8y_DownloadConfigFile) {
      const { data } = await this.inventory.detail(this.device().id);
      this.device.set(data);
      // Also for sends this tab didn't start, such as one still pending at a reload.
      void this.cleanUp(type).catch(() => undefined);
    }
    void this.loadAllTexts();
  }

  private upsert(op: ConfigOp): void {
    if (!op.id) {
      return;
    }
    this.operations.update(list => {
      const i = list.findIndex(o => String(o.id) === String(op.id));
      return i < 0 ? [...list, op] : list.map((o, j) => (j === i ? { ...o, ...op } : o));
    });
  }

  /** Loads every file's content, and compares a newer snapshot with the last send. */
  private async loadAllTexts(): Promise<void> {
    await Promise.all(
      this.files().map(async f => {
        if (!f.source) {
          return;
        }
        await this.loadText(f.source);
        const snapshot = this.snapshots().get(f.file.type);
        const sent = lastSend({ device: this.device(), operations: this.operations() }, f.file.type);
        const pair = `${f.file.type} ${snapshot?.id} ${sent?.url}`;
        if (snapshot && sent && snapshot.time > sent.time && !this.compared.has(pair)) {
          this.compared.add(pair);
          const [a, b] = await Promise.all([
            this.loadText({ kind: 'snapshot', id: snapshot.id, time: snapshot.time }),
            this.loadText({ kind: 'sent', url: sent.url, time: sent.time }),
          ]);
          if (a !== undefined && b !== undefined) {
            this.sameAsSent.update(m => new Map(m).set(f.file.type, a === b));
          }
        }
      })
    );
  }

  /** Cleans up after sends that finished recently, e.g. while the tab was closed. */
  private async cleanUpRecent(): Promise<void> {
    const now = Date.now();
    const types = new Set(
      this.operations()
        .filter(op => op.c8y_DownloadConfigFile?.type && fileOfType(op.c8y_DownloadConfigFile.type))
        .filter(op => (op.status === 'SUCCESSFUL' || op.status === 'FAILED') && now - Date.parse(op.creationTime ?? '') < CLEAN_UP_WINDOW_MS)
        .map(op => op.c8y_DownloadConfigFile!.type!)
    );
    for (const type of types) {
      if (!this.cleaned.has(type)) {
        this.cleaned.add(type);
        await this.cleanUp(type).catch(() => undefined);
      }
    }
  }

  private async download(source: ContentSource): Promise<string> {
    if (source.kind === 'snapshot') {
      const response = await this.eventBinaries.download(source.id);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.text();
    }
    const id = binaryIdOf(source.url);
    if (id) {
      const response = await this.binaries.download(id);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response.text();
    }
    return this.repository.getBinaryText(source.url, { allowExternal: false });
  }
}

/** The key of a content source's text: an upload or entry by URL, a snapshot by event id. */
export function keyOf(source: ContentSource): string {
  return source.kind === 'sent' ? `sent:${source.url}` : `snapshot:${source.id}`;
}
