import { Component, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { CoreModule, ModalService, Status } from '@c8y/ngx-components';
import { gettext } from '@c8y/ngx-components/gettext';
import { EditorComponent, loadMonacoEditor } from '@c8y/ngx-components/editor';
import type * as Monaco from 'monaco-editor';

import { emitToml, type Config } from '../generated/config-builder';
import type { FileChecks } from '../shared/file-checks';
import { commentLines } from '../shared/form-model';
import type { LibraryCatalog } from '../shared/libraries';
import { type FileKind, isValidConnectorName, normalizeName } from '../shared/naming';
import { packagedClash, serviceNameOf, setServiceName } from '../shared/service-name';
import { secretRanges } from '../shared/secrets';
import { emitLibraryToml, writeKeepingLayout } from '../shared/toml-write';
import { TOML_LANGUAGE_ID, tomlLanguage } from '../shared/toml-language';
import { ConnectorFormComponent } from './connector-form.component';
import { LibraryFormComponent } from './library-form.component';

const MARKER_OWNER = 'tedge-dot';

/** A form edit, after it was written into the text. */
export interface FormEdit {
  config: Config;
  /** Whether the edit switched a connector file's protocol. */
  protocolChanged: boolean;
}

/**
 * One connector file or point library in the form or TOML view, with the editor's checks: the
 * problems and warnings of `checks`, syntax markers, passwords blurred until shown, and a warning
 * for a packaged example's service name. The editor page and a gateway's OT connectors tab wrap
 * it with their own fields and actions, and check the text themselves (see file-checks.ts).
 */
@Component({
  selector: 'tdot-file-editor',
  imports: [CoreModule, EditorComponent, ConnectorFormComponent, LibraryFormComponent],
  template: `
    @if (view() === 'form') {
      @if (checks(); as r) {
        @if (r.syntax) {
          <div class="alert alert-danger" role="alert">
            {{ 'The form cannot show a file with a syntax error. Fix it in the TOML view.' | translate }}
            ({{ 'line' | translate }} {{ r.syntax.line }})
            <button type="button" class="btn btn-default btn-sm m-l-8" (click)="view.set('toml')">{{ 'Open the TOML view' | translate }}</button>
          </div>
        } @else if (isLibrary()) {
          @if (r.config?.['library'] === undefined) {
            <div class="alert alert-info" role="status">
              {{ 'This file has no [library] table, so the form cannot show it. Edit it in the TOML view.' | translate }}
            </div>
          } @else {
            <tdot-library-form [config]="r.config!" [errors]="r.fields" [protocolFixed]="protocolFixed()" (configChange)="onFormChange($event)" (pointsFromNamespace)="pointsFromNamespace.emit(undefined)" />
          }
        } @else if (!r.config?.['connector']) {
          <div class="alert alert-info" role="status">
            {{ 'This file has no [connector] table, so the form cannot show it. Edit it in the TOML view.' | translate }}
          </div>
        } @else {
          <tdot-connector-form [config]="r.config!" [errors]="r.fields" [catalog]="catalog()" (configChange)="onFormChange($event)" (pointsFromNamespace)="pointsFromNamespace.emit($event)" />
        }
      }
    } @else {
      @if (hasSecrets()) {
        <div class="d-flex a-i-center gap-8 m-b-8">
          <label class="c8y-switch m-b-0">
            <input type="checkbox" [checked]="showSecrets()" (change)="showSecrets.set(!showSecrets())" />
            <span></span>
            <span>{{ 'Show passwords' | translate }}</span>
          </label>
          <span class="text-muted small">
            {{ 'This file holds passwords as plain text. A password_file on the gateway keeps them out of the file.' | translate }}
          </span>
        </div>
      }
      <c8y-form-group class="tdot-editor">
        <label class="sr-only" [for]="editorId()">{{ 'TOML' | translate }}</label>
        <c8y-editor
          [id]="editorId()"
          name="content"
          [ngModel]="text()"
          (ngModelChange)="text.set($event)"
          [editorOptions]="editorOptions"
          (editorInit)="onEditorInit($event)"
        ></c8y-editor>
      </c8y-form-group>
    }

    @if (serviceClash(); as clash) {
      <div class="alert alert-warning m-t-8 m-b-0" role="status">
        {{ clashText(clash) }}
        @if (ownServiceName(); as own) {
          <button type="button" class="btn btn-default btn-sm m-l-8" (click)="useOwnServiceName()">
            {{ 'Use' | translate }} {{ own }}
          </button>
        }
      </div>
    }
    <div class="p-t-8" role="status" aria-live="polite">
      @if (checks(); as r) {
        @if (r.syntax) {
          <p class="text-danger">
            <i c8yIcon="exclamation-circle"></i>
            {{ 'Line' | translate }} {{ r.syntax.line }}, {{ 'column' | translate }} {{ r.syntax.column }}:
            {{ r.syntax.message }}
          </p>
        } @else if (r.fields.length || r.warnings.length) {
          <ul class="list-unstyled m-b-0">
            @for (f of r.fields; track f.path + f.message) {
              <li class="text-danger"><i c8yIcon="exclamation-circle"></i> {{ f.label }}: {{ f.message }}</li>
            }
            @for (f of r.warnings; track f.path + f.message) {
              <li class="text-warning"><i c8yIcon="exclamation-triangle"></i> {{ f.label }}: {{ f.message }}</li>
            }
          </ul>
        } @else {
          <p class="text-success m-b-0">
            <i c8yIcon="check-circle"></i>
            {{ (isLibrary()
              ? 'Matches the point-library schema.'
              : 'Matches the contract schema, and every point library it references exists.') | translate }}
          </p>
        }
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
      }
      :host ::ng-deep .tdot-secret {
        filter: blur(5px);
      }
      .tdot-editor c8y-editor {
        display: block;
        height: var(--tdot-editor-height, max(360px, 55vh));
        border: 1px solid var(--c8y-form-control-border-color-default, #ccc);
      }
    `,
  ],
})
export class FileEditorComponent {
  private readonly modal = inject(ModalService);

  readonly kind = input.required<FileKind>();
  readonly text = model('');
  /** The checks of `text`, which the host computes: it decides what a problem is. */
  readonly checks = input.required<FileChecks>();
  /** The libraries a connector file may reference, for the form's dropdown and inherited points. */
  readonly catalog = input<LibraryCatalog | undefined>(undefined);
  /** For a library: whether its protocol is fixed. */
  readonly protocolFixed = input(false);
  /** The file name as entered, for the packaged service-name warning. */
  readonly fileName = input('');
  readonly view = model<'form' | 'toml'>('form');
  /** The TOML view's element id, for its label. */
  readonly editorId = input('tdot-toml');

  /** After a form edit was written into the text. */
  readonly formEdit = output<FormEdit>();
  /** The service name "Use …" set. */
  readonly serviceNameSet = output<string>();
  /** Add points from a namespace scan: for a connector file, to the device with this index. */
  readonly pointsFromNamespace = output<number | undefined>();

  readonly editorOptions: Monaco.editor.IStandaloneEditorConstructionOptions = {
    language: TOML_LANGUAGE_ID,
    minimap: { enabled: false },
    automaticLayout: true,
    scrollBeyondLastLine: false,
    tabSize: 2,
  };

  readonly isLibrary = computed(() => this.kind() === 'library');
  /** The packaged example file whose service name this connector file uses, if any. */
  readonly serviceClash = computed(() =>
    this.isLibrary() ? undefined : packagedClash(this.checks().config?.['connector']?.service_name, this.fileName())
  );
  /** The service name the file name gives, once that is valid. */
  readonly ownServiceName = computed(() => {
    const name = normalizeName(this.fileName());
    return isValidConnectorName(name) ? serviceNameOf(name) : undefined;
  });
  /** Where the TOML view's secrets are (blurred until shown). */
  readonly secrets = computed(() => secretRanges(this.text()));
  readonly hasSecrets = computed(() => this.secrets().length > 0);
  readonly showSecrets = signal(false);

  private monaco?: typeof Monaco;
  private editor?: Monaco.editor.IStandaloneCodeEditor;
  private secretDecorations?: Monaco.editor.IEditorDecorationsCollection;

  constructor() {
    effect(() => this.applyMarkers(this.checks()));
    effect(() => this.applySecretMask(this.showSecrets() ? [] : this.secrets()));
    // The TOML view's editor goes away with the view.
    effect(() => {
      if (this.view() === 'form') {
        this.editor = undefined;
        this.secretDecorations = undefined;
      }
    });
  }

  clashText(clash: { file: string; serviceName: string }): string {
    return (
      `The service name ${clash.serviceName} is the one the packaged example file ${clash.file}.toml uses. ` +
      'On a gateway that runs that file too, both connectors would share one MQTT identity and keep ' +
      'knocking each other off the broker. Give this file a service name of its own.'
    );
  }

  /** Sets the service name the file name gives, as a new file gets by default. */
  useOwnServiceName(): void {
    const own = this.ownServiceName();
    const text = own ? setServiceName(this.text(), own) : undefined;
    if (own && text !== undefined) {
      this.text.set(text);
      this.serviceNameSet.emit(own);
    }
  }

  /**
   * A form edit, written into the file's text so its comments and layout stay. When the edit
   * cannot be written that way, the whole file is rewritten in the standard layout, after asking
   * if that drops anything.
   */
  async onFormChange(config: Config): Promise<void> {
    const text = this.text();
    const protocolBefore = this.checks().config?.['connector']?.protocol;
    const kept = writeKeepingLayout(text, config);
    if (kept !== undefined) {
      this.text.set(kept);
    } else {
      const current = this.checks().config;
      const losesNothing = !!current && this.emit(current) === text;
      if (!losesNothing && !(await this.confirmRewrite(commentLines(text)))) {
        return;
      }
      this.text.set(this.emit(config));
    }
    this.formEdit.emit({ config, protocolChanged: config['connector']?.protocol !== protocolBefore });
  }

  /** The file in the standard layout of its kind. */
  private emit(config: Config): string {
    return this.isLibrary() ? emitLibraryToml(config) : emitToml(config);
  }

  private async confirmRewrite(comments: number): Promise<boolean> {
    const drops = comments > 0 ? ` and drops its ${comments} comment ${comments === 1 ? 'line' : 'lines'}` : '';
    return this.modal
      .confirm(
        gettext('Rewrite the file?'),
        `This change cannot be written into the file as it is. Applying it rewrites the whole file in the standard layout${drops}. Cancel keeps the file unchanged.`,
        Status.WARNING,
        { ok: gettext('Rewrite the file'), cancel: gettext('Cancel') }
      )
      .then(ok => ok !== false)
      .catch(() => false);
  }

  async onEditorInit(editor: Monaco.editor.IStandaloneCodeEditor): Promise<void> {
    this.editor = editor;
    const monaco = await loadMonacoEditor();
    this.monaco = monaco;
    registerToml(monaco);
    const model = editor.getModel();
    if (model) {
      monaco.editor.setModelLanguage(model, TOML_LANGUAGE_ID);
    }
    this.applyMarkers(this.checks());
    this.secretDecorations = editor.createDecorationsCollection();
    this.applySecretMask(this.showSecrets() ? [] : this.secrets());
  }

  /** Blurs the values of passwords and tokens in the TOML view; the text itself is unchanged. */
  private applySecretMask(ranges: ReturnType<typeof secretRanges>): void {
    if (!this.monaco || !this.secretDecorations) {
      return;
    }
    const monaco = this.monaco;
    this.secretDecorations.set(
      ranges.map(r => ({
        range: new monaco.Range(r.line, r.start, r.line, r.end),
        options: { inlineClassName: 'tdot-secret', stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
      }))
    );
  }

  private applyMarkers(result: FileChecks): void {
    const model = this.editor?.getModel();
    if (!this.monaco || !model) {
      return;
    }
    const syntax = result.syntax;
    this.monaco.editor.setModelMarkers(
      model,
      MARKER_OWNER,
      syntax
        ? [
            {
              startLineNumber: syntax.line,
              startColumn: syntax.column,
              endLineNumber: syntax.line,
              endColumn: syntax.column + 1,
              message: syntax.message,
              severity: this.monaco.MarkerSeverity.Error,
            },
          ]
        : []
    );
  }
}

/** Registers the TOML language with Monaco once. */
export function registerToml(monaco: typeof Monaco): void {
  if (!monaco.languages.getLanguages().some(l => l.id === TOML_LANGUAGE_ID)) {
    monaco.languages.register({ id: TOML_LANGUAGE_ID, extensions: ['.toml'] });
    monaco.languages.setMonarchTokensProvider(TOML_LANGUAGE_ID, tomlLanguage as Monaco.languages.IMonarchLanguage);
  }
}
