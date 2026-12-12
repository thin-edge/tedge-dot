import { Component, inject, signal } from '@angular/core';
import { IManagedObject } from '@c8y/client';
import { AlertService, CoreModule } from '@c8y/ngx-components';
import { BsModalRef } from 'ngx-bootstrap/modal';

import { ConnectorOperationsService } from '../shared/connector-operations.service';
import type { EntryScope } from '../shared/queries';
import { DiffViewComponent } from './diff-view.component';
import { EntryListComponent } from './entry-list.component';

/**
 * Replace with repository entry: pick one of the entries for the file, see what it changes in the
 * pane's content, and load it as a change. Nothing changes on the gateway until Install.
 */
@Component({
  selector: 'tdot-replace-entry',
  imports: [CoreModule, EntryListComponent, DiffViewComponent],
  providers: [ConnectorOperationsService],
  template: `
    <div class="modal-header dialog-header">
      <i c8yIcon="exchange"></i>
      <h4 class="modal-title">{{ 'Replace with repository entry' | translate }}</h4>
    </div>
    <div class="modal-body">
      <tdot-entry-list [scope]="scope" [selectedId]="entry()?.id" maxHeight="200px" (picked)="pick($event)" />
      @if (entry(); as picked) {
        <p class="text-label-small m-t-16 m-b-4 text-truncate">{{ 'Changes' | translate }} · {{ picked['name'] }}</p>
        @if (text() === undefined) {
          <p class="text-muted">{{ 'Loading' | translate }}</p>
        } @else if (text() === current) {
          <p class="text-muted">{{ 'No changes' | translate }}</p>
        } @else {
          <tdot-diff-view [before]="current" [after]="text()!" style="--tdot-editor-height: 280px" />
        }
      }
    </div>
    <div class="modal-footer">
      <button class="btn btn-default" type="button" (click)="ref.hide()">{{ 'Cancel' | translate }}</button>
      <button class="btn btn-primary" type="button" [disabled]="text() === undefined || text() === current" (click)="replace()">
        {{ 'Replace' | translate }}
      </button>
    </div>
  `,
})
export class ReplaceEntryComponent {
  readonly ref = inject(BsModalRef);
  private readonly ops = inject(ConnectorOperationsService);
  private readonly alert = inject(AlertService);

  /** The entries to offer. */
  scope: EntryScope = { type: '' };
  /** The pane's content, to compare an entry with. */
  current = '';
  /** Takes the entry picked, with its content. */
  onReplace: (entry: IManagedObject, text: string) => void = () => undefined;

  readonly entry = signal<IManagedObject | undefined>(undefined);
  readonly text = signal<string | undefined>(undefined);

  async pick(entry: IManagedObject): Promise<void> {
    this.entry.set(entry);
    this.text.set(undefined);
    try {
      const text = await this.ops.entryText(entry);
      if (this.entry() === entry) {
        this.text.set(text);
      }
    } catch (e) {
      this.alert.addServerFailure(e);
    }
  }

  replace(): void {
    const entry = this.entry();
    const text = this.text();
    if (entry && text !== undefined) {
      this.onReplace(entry, text);
      this.ref.hide();
    }
  }
}
