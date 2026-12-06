import React from 'react';
import { observer } from 'mobx-react-lite';

import { useStore } from '../../contexts/StoreContext';
import FileTags from '../../components/FileTag';
import ImageInfo from '../../components/ImageInfo';
import { IconButton, IconSet } from 'widgets';
import { shell } from 'electron';
import { IS_PREVIEW_WINDOW } from 'common/window';

const Inspector = observer(() => {
  const { uiStore, fileStore } = useStore();

  if (uiStore.firstItem >= fileStore.fileList.length || !uiStore.isInspectorOpen) {
    return (
      <aside id="inspector">
        <Placeholder />
      </aside>
    );
  }

  const first = fileStore.fileList[uiStore.firstItem];
  const path = first.absolutePath;

  return (
    <aside id="inspector">
      <section>
        <ImageInfo file={first} />
      </section>
      <section>
        <header>
          <h2>Path to file</h2>
        </header>
        <div className="input-file">
          <input readOnly className="input input-file-value" value={path} />
          <IconButton
            icon={IconSet.FOLDER_CLOSE}
            onClick={() => shell.showItemInFolder(path)}
            text="Open in file explorer"
          />
        </div>
      </section>
      {/* Modifying state in preview window is not supported (not in sync updated in main window) */}
      {!IS_PREVIEW_WINDOW && (
        <>
          <LineageInspectorSection fileId={first.id} />
          <section>
            <header>
              <h2>Tags</h2>
            </header>
            <FileTags file={first} />
          </section>
        </>
      )}
    </aside>
  );
});

export default Inspector;

const LineageInspectorSection = observer(({ fileId }: { fileId: string }) => {
  const { lineageStore, uiStore } = useStore();
  const sourceMatch = lineageStore.sourceMatchFor(fileId);
  const galleryMatches = lineageStore.galleryMatchesFor(fileId);

  const sourceFolder =
    sourceMatch !== undefined
      ? lineageStore.getSourceFolder(sourceMatch.sourceFolderId)
      : undefined;

  return (
    <section>
      <header>
        <h2>Lineage</h2>
      </header>
      <div className="inspector-lineage">
        {!lineageStore.hasScanned ? (
          <div className="inspector-lineage-actions">
            <button
              type="button"
              className="inspector-lineage-btn"
              disabled={lineageStore.isScanning}
              onClick={() => void lineageStore.scan()}
            >
              {lineageStore.isScanning ? 'Scanning lineage…' : 'Scan lineage'}
            </button>
          </div>
        ) : sourceMatch !== undefined && sourceFolder !== undefined ? (
          <div
            className={`inspector-lineage-card ${
              sourceFolder.kind === 'digital' ? 'is-digital' : ''
            }`}
          >
            <span className="inspector-lineage-folder">{sourceFolder.name}</span>
            <span className="inspector-lineage-file">{sourceMatch.sourceFile.name}</span>
            <div className="inspector-lineage-actions">
              <button
                type="button"
                className="inspector-lineage-btn"
                onClick={() =>
                  lineageStore.openFolderInLibrary(
                    sourceFolder.folderPath,
                    sourceMatch.sourceFile.id,
                  )
                }
              >
                Open Source →
              </button>
              <button
                type="button"
                className="inspector-lineage-btn"
                onClick={() => uiStore.openLineage({ type: 'source', id: sourceFolder.id })}
              >
                Show in Graph
              </button>
            </div>
          </div>
        ) : galleryMatches.length > 0 ? (
          <div className="inspector-lineage-card">
            <span className="inspector-lineage-folder">
              Exported to {galleryMatches.length}{' '}
              {galleryMatches.length === 1 ? 'gallery' : 'galleries'}
            </span>
            <div className="inspector-lineage-actions">
              {galleryMatches.map((m) => {
                const gal = lineageStore.getGalleryFolder(m.galleryFolderId);
                if (gal === undefined) {
                  return null;
                }
                return (
                  <button
                    key={m.galleryFile.id}
                    type="button"
                    className="inspector-lineage-btn"
                    title={m.galleryFile.name}
                    onClick={() =>
                      lineageStore.openFolderInLibrary(gal.folderPath, m.galleryFile.id)
                    }
                  >
                    {gal.name} →
                  </button>
                );
              })}
              <button
                type="button"
                className="inspector-lineage-btn"
                onClick={() =>
                  uiStore.openLineage({ type: 'source', id: galleryMatches[0].sourceFolderId })
                }
              >
                Show in Graph
              </button>
            </div>
          </div>
        ) : (
          <span className="inspector-lineage-muted">No linked source roll or gallery export</span>
        )}
      </div>
    </section>
  );
});

const Placeholder = () => {
  return (
    <section>
      <header>
        <h2>No image selected</h2>
      </header>
    </section>
  );
};
