import { observer } from 'mobx-react-lite';
import React from 'react';
import { useLazy } from 'src/frontend/hooks/useLazy';
import PopupWindow from '../../components/PopupWindow';
import Tabs, { TabItem } from '../../components/Tabs';
import { useStore } from '../../contexts/StoreContext';
import { Advanced } from './Advanced';
import { Appearance } from './Appearance';
import { BackgroundProcesses } from './BackgroundProcesses';
import { ImageFormatPicker } from './ImageFormatPicker';
import { ImportExport } from './ImportExport';
import { Screensaver } from './Screensaver';
import { Shortcuts } from './Shortcuts';
import { StartupBehavior } from './StartupBehavior';

const Settings = () => {
  const { uiStore } = useStore();

  if (!uiStore.isSettingsOpen) {
    return null;
  }

  return (
    <PopupWindow
      onClose={uiStore.closeSettings}
      windowName="settings"
      closeOnEscape
      additionalCloseKey={uiStore.hotkeyMap.toggleSettings}
    >
      <div id="settings" className={uiStore.theme}>
        <SettingsTabs />
      </div>
    </PopupWindow>
  );
};

export default observer(Settings);

const SettingsTabs = () => {
  const SETTINGS_TABS = useLazy<TabItem[]>(() => [
    {
      label: 'Appearance',
      content: Appearance,
    },
    {
      label: 'Keyboard Shortcuts',
      content: Shortcuts,
    },
    {
      label: 'Startup Behavior',
      content: StartupBehavior,
    },
    {
      label: 'Screensaver',
      content: Screensaver,
    },
    {
      label: 'Image Formats',
      content: ImageFormatPicker,
    },
    {
      label: 'Import/Export',
      content: ImportExport,
    },
    {
      label: 'Background Processes',
      content: BackgroundProcesses,
    },
    {
      label: 'Advanced',
      content: Advanced,
    },
  ]);

  return <Tabs label="Settings" items={SETTINGS_TABS} />;
};
