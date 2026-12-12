import { Component, OnDestroy, computed, inject, input, output, signal } from '@angular/core';
import { IIdentified, IManagedObject, IResultList, InventoryService } from '@c8y/client';
import { AlertService, CoreModule } from '@c8y/ngx-components';
import { Observable, catchError, from, of, tap } from 'rxjs';

import { fileOfType } from '../shared/naming';
import { type EntryScope, entryPickerQuery } from '../shared/queries';
import { shortTime } from './labels';

/** How long typing pauses before the list searches. */
const SEARCH_DELAY_MS = 300;

/**
 * Repository entries to pick one from: a search by name and a list, newest first, that loads more
 * as it scrolls, so any number of entries works. For Replace with repository entry and Add file's
 * *Repository entry* start.
 */
@Component({
  selector: 'tdot-entry-list',
  imports: [CoreModule],
  template: `
    <div class="input-group input-group-search m-b-8">
      <input
        type="search"
        class="form-control"
        [ngModel]="typed()"
        (ngModelChange)="search($event)"
        [placeholder]="'Search by name' | translate"
        [attr.aria-label]="'Search by name' | translate"
      />
      <span class="input-group-addon"><i c8yIcon="search"></i></span>
    </div>
    <div class="tdot-entries" [style.max-height]="maxHeight()">
      <c8y-list-group>
        <c8y-li *c8yFor="let e of entries$(); loadMore: 'auto'" [dense]="true" [active]="e.id === selectedId()" class="pointer" (click)="pick(e)">
          <c8y-li-radio [selected]="e.id === selectedId()"></c8y-li-radio>
          <c8y-li-body>
            <div class="text-truncate" [title]="e['name']">{{ e['name'] }}</div>
            <small class="text-muted">{{ details(e) }}</small>
          </c8y-li-body>
        </c8y-li>
      </c8y-list-group>
      @if (empty()) {
        <c8y-ui-empty-state [icon]="'file-text'" [title]="'No repository entries' | translate" [horizontal]="true"></c8y-ui-empty-state>
      }
    </div>
  `,
  styles: [
    `
      .tdot-entries {
        overflow-y: auto;
      }
    `,
  ],
})
export class EntryListComponent implements OnDestroy {
  private readonly inventory = inject(InventoryService);
  private readonly alert = inject(AlertService);

  /** Which entries to list. */
  readonly scope = input.required<EntryScope>();
  /** The id of the entry picked. */
  readonly selectedId = input<string | number | undefined>(undefined);
  /** The list's height before it scrolls, as CSS. */
  readonly maxHeight = input('240px');
  readonly picked = output<IManagedObject>();

  /** The search field as typed; the list follows `term` once typing pauses. */
  readonly typed = signal('');
  private readonly term = signal('');
  private timer?: ReturnType<typeof setTimeout>;
  /** The first page came back without entries. (c8yFor's count adds up over searches, and its "not found" is an end-of-list hint.) */
  readonly empty = signal(false);

  readonly entries$ = computed<Observable<IResultList<IIdentified>>>(() =>
    from(this.inventory.list({ query: entryPickerQuery(this.scope(), this.term()), pageSize: 10, withTotalPages: true })).pipe(
      tap(result => this.empty.set(!result.data.length)),
      catchError(e => {
        this.empty.set(false);
        this.alert.addServerFailure(e);
        return of({ data: [] } as unknown as IResultList<IIdentified>);
      })
    )
  );

  search(value: string): void {
    this.typed.set(value);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.term.set(value.trim()), SEARCH_DELAY_MS);
  }

  pick(entry: IIdentified): void {
    if (entry.id !== this.selectedId()) {
      this.picked.emit(entry as IManagedObject);
    }
  }

  /** The entry's file when the list holds several types, its device type, and when it changed. */
  details(entry: IIdentified): string {
    const scope = this.scope();
    const file = 'type' in scope ? undefined : fileOfType(String(entry['configurationType'] ?? ''));
    const changed = entry['lastUpdated'] ? shortTime(String(entry['lastUpdated'])) : '';
    return [file ? `${file.name}.toml` : '', entry['deviceType'] ?? '', changed].filter(Boolean).join(' · ');
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
  }
}
