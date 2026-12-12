import { Component, ElementRef, OnDestroy, effect, input, viewChild } from '@angular/core';
import { loadMonacoEditor } from '@c8y/ngx-components/editor';
import type * as Monaco from 'monaco-editor';

import { registerToml } from '../connectors/file-editor.component';
import { maskSecrets } from '../shared/secrets';
import { TOML_LANGUAGE_ID } from '../shared/toml-language';

/**
 * Two versions of a file in Monaco's diff editor, read-only: side by side where there is room,
 * inline otherwise, with unchanged lines folded. Passwords are masked in both.
 */
@Component({
  selector: 'tdot-diff-view',
  template: `<div #host class="tdot-diff"></div>`,
  styles: [
    `
      :host {
        display: block;
      }
      .tdot-diff {
        height: var(--tdot-editor-height, max(360px, 55vh));
        border: 1px solid var(--c8y-form-control-border-color-default, #ccc);
      }
    `,
  ],
})
export class DiffViewComponent implements OnDestroy {
  readonly before = input('');
  readonly after = input('');

  private readonly host = viewChild.required<ElementRef<HTMLElement>>('host');
  private monaco?: typeof Monaco;
  private editor?: Monaco.editor.IStandaloneDiffEditor;
  private models: Monaco.editor.ITextModel[] = [];
  private destroyed = false;

  constructor() {
    effect(() => void this.show(maskSecrets(this.before()), maskSecrets(this.after())));
  }

  private async show(before: string, after: string): Promise<void> {
    if (!this.monaco) {
      this.monaco = await loadMonacoEditor();
      registerToml(this.monaco);
    }
    if (this.destroyed) {
      return;
    }
    const monaco = this.monaco;
    if (!this.editor) {
      this.editor = monaco.editor.createDiffEditor(this.host().nativeElement, {
        readOnly: true,
        originalEditable: false,
        automaticLayout: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        renderSideBySide: true,
        useInlineViewWhenSpaceIsLimited: true,
        hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 3, revealLineCount: 20 },
      });
    }
    const original = monaco.editor.createModel(before, TOML_LANGUAGE_ID);
    const modified = monaco.editor.createModel(after, TOML_LANGUAGE_ID);
    this.editor.setModel({ original, modified });
    this.models.forEach(m => m.dispose());
    this.models = [original, modified];
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.editor?.dispose();
    this.models.forEach(m => m.dispose());
  }
}
