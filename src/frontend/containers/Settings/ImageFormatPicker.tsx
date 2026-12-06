import { observer } from 'mobx-react-lite';
import React, { ReactNode, useCallback, useState } from 'react';
import { IMG_EXTENSIONS, IMG_EXTENSIONS_TYPE, RAW_EXTENSIONS, isRawExtension } from 'src/api/file';
import { RendererMessenger } from 'src/ipc/renderer';
import { Button, Checkbox, IconSet, Toggle } from 'widgets';
import { useStore } from '../../contexts/StoreContext';

export const ImageFormatPicker = observer(() => {
  const { locationStore, fileStore } = useStore();

  const [removeDisabledImages, setRemoveDisabledImages] = useState(true);
  const toggleRemoveDisabledImages = useCallback(() => setRemoveDisabledImages((val) => !val), []);

  const [newEnabledFileExtensions, setNewEnabledFileExtensions] = useState(
    new Set(locationStore.enabledFileExtensions),
  );
  const toggleExtension = useCallback(
    (ext: IMG_EXTENSIONS_TYPE) => {
      const newNewEnabledFileExtensions = new Set(newEnabledFileExtensions);
      if (newEnabledFileExtensions.has(ext)) {
        newNewEnabledFileExtensions.delete(ext);
      } else {
        newNewEnabledFileExtensions.add(ext);
      }
      setNewEnabledFileExtensions(newNewEnabledFileExtensions);
    },
    [newEnabledFileExtensions],
  );

  const onSubmit = useCallback(async () => {
    if (removeDisabledImages) {
      const extensionsToDelete = IMG_EXTENSIONS.filter((ext) => !newEnabledFileExtensions.has(ext));

      for (const ext of extensionsToDelete) {
        await fileStore.deleteFilesByExtension(ext);
      }
    }

    locationStore.setSupportedImageExtensions(newEnabledFileExtensions);

    window.alert('Atlas will restart to load your new preferences.');

    RendererMessenger.reload();
  }, [fileStore, locationStore, newEnabledFileExtensions, removeDisabledImages]);

  const standardExtensions = IMG_EXTENSIONS.filter((ext) => !isRawExtension(ext));
  const allRawEnabled = RAW_EXTENSIONS.every((ext) => newEnabledFileExtensions.has(ext));
  const toggleAllRaw = useCallback(() => {
    const next = new Set(newEnabledFileExtensions);
    if (allRawEnabled) {
      RAW_EXTENSIONS.forEach((ext) => next.delete(ext));
    } else {
      RAW_EXTENSIONS.forEach((ext) => next.add(ext));
    }
    setNewEnabledFileExtensions(next);
  }, [allRawEnabled, newEnabledFileExtensions]);

  // TODO: group extensions by type: JPG+JPEG+JFIF, TIF+TIFF, etc
  return (
    <>
      <fieldset>
        <legend>Image formats to be discovered by Atlas in your Sources</legend>
        <div className="checkbox-set-container">
          {standardExtensions.map((ext) => (
            <Checkbox
              key={ext}
              checked={newEnabledFileExtensions.has(ext)}
              onChange={() => toggleExtension(ext)}
            >
              {ext}
              {imageFormatInts[ext] && <> {imageFormatInts[ext]}</>}
            </Checkbox>
          ))}
        </div>
      </fieldset>

      <fieldset style={{ marginTop: '0.75rem' }}>
        <legend>Camera RAW (uses embedded JPEG preview, strictly read-only)</legend>
        <div style={{ marginBottom: '0.5rem' }}>
          <Button
            text={allRawEnabled ? 'Disable all RAW' : 'Enable all RAW'}
            onClick={toggleAllRaw}
          />
        </div>
        <div className="checkbox-set-container">
          {RAW_EXTENSIONS.map((ext) => (
            <Checkbox
              key={ext}
              checked={newEnabledFileExtensions.has(ext)}
              onChange={() => toggleExtension(ext)}
            >
              {ext}
            </Checkbox>
          ))}
        </div>
      </fieldset>

      <Toggle checked={removeDisabledImages} onChange={toggleRemoveDisabledImages}>
        Remove images with disabled file extensions after save
      </Toggle>

      <Button
        text="Reset"
        onClick={() => setNewEnabledFileExtensions(new Set(locationStore.enabledFileExtensions))}
      />
      <Button
        text="Save"
        styling="filled"
        onClick={onSubmit}
        disabled={
          newEnabledFileExtensions.size === 0 ||
          // Disabled if identical
          (newEnabledFileExtensions.size === locationStore.enabledFileExtensions.size &&
            Array.from(newEnabledFileExtensions.values()).every((ext) =>
              locationStore.enabledFileExtensions.has(ext),
            ))
        }
      />
    </>
  );
});

const imageFormatInts: Partial<Record<IMG_EXTENSIONS_TYPE, ReactNode>> = {
  exr: (
    <span
      // TODO: Get TooltipLayer working in PopupWindow: tried a bunch of things but no bueno
      title="Experimental: May slow down the application when enabled (disabled by default)"
      className="info-icon"
    >
      {IconSet.WARNING}
    </span>
  ),
};
