import React, { useState } from 'react';

export type TabItem = {
  label: string;
  content: () => JSX.Element;
};

type TabsProps = {
  /** Names the list of tabs for screen readers, and keeps the ids of two lists apart */
  label: string;
  items: readonly TabItem[];
};

/** Tabs down the left, the chosen one's page beside them: the layout of Settings */
const Tabs = ({ label, items }: TabsProps) => {
  const [selection, setSelection] = useState(0);
  const prefix = label.toLowerCase().replace(/\W+/g, '-');

  const handleKeydown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      setSelection((id) => Math.min(id + 1, items.length - 1));
    } else if (event.key === 'ArrowUp') {
      setSelection((id) => Math.max(id - 1, 0));
    }
  };

  return (
    <div className="tabs">
      <div
        role="tablist"
        aria-orientation="vertical"
        aria-label={label}
        onKeyDownCapture={handleKeydown}
      >
        {items.map((item, id) => (
          <button
            key={id}
            role="tab"
            id={`${prefix}_tab_${id}`}
            aria-controls={`${prefix}_tabpanel_${id}`}
            aria-selected={id === selection}
            tabIndex={id === selection ? 0 : -1}
            onClick={() => setSelection(id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {items.map(({ label: name, content: Content }, id) => (
        <div
          key={id}
          role="tabpanel"
          style={id === selection ? undefined : { display: 'none' }}
          id={`${prefix}_tabpanel_${id}`}
          aria-labelledby={`${prefix}_tab_${id}`}
        >
          <h2>{name}</h2>
          <Content />
        </div>
      ))}
    </div>
  );
};

export default Tabs;
