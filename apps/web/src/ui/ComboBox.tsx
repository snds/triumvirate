import { useEffect, useState, type ReactNode } from 'react';
import { Button, ComboBox as AriaComboBox, Input, Label, ListBox, ListBoxItem, Popover, useFilter } from 'react-aria-components';
import { Icon } from '../components/Icon.tsx';

export type ComboOption = {
  id: string;
  label: string;
  /** More words typing matches, beyond the label ("season 26 s26"). The field always shows the label. */
  keywords?: string;
  /** Trailing detail, e.g. a season number. */
  end?: ReactNode;
};

/**
 * Pick one from a long list by typing: a select whose trigger is a text field. Opening it shows
 * every option; typing narrows them (label and `keywords`, so a season matches by name or number).
 * Leaving the field without picking puts the current choice back.
 *
 * Anatomy: root (`className`) › label › field (.combo__field: input + chevron button)
 *          › popover (`.menu.select__list`) › option (`.menu__item`, selected gets `is-selected`)
 */
export function ComboBox({ label, labelClassName = 'field__label', value, options, onChange, className, emptyText = 'No matches' }: {
  label: string;
  labelClassName?: string;
  value: string;
  options: readonly ComboOption[];
  onChange: (id: string) => void;
  className?: string;
  emptyText?: string;
}) {
  const { contains } = useFilter({ sensitivity: 'base' });
  const label0 = (id: string) => options.find((o) => o.id === id)?.label ?? '';
  // The field shows the chosen label; the list narrows only while you're typing.
  const [input, setInput] = useState(() => label0(value));
  const [typing, setTyping] = useState(false);
  useEffect(() => { setInput(label0(value)); setTyping(false); }, [value, options]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = typing ? options.filter((o) => contains(`${o.label} ${o.keywords ?? ''}`, input.trim())) : options;
  return (
    <AriaComboBox
      className={`combo${className ? ` ${className}` : ''}`}
      items={shown}
      inputValue={input}
      onInputChange={(v) => { setInput(v); setTyping(v !== label0(value)); }}
      selectedKey={value}
      onSelectionChange={(k) => { if (k === null) return; setInput(label0(String(k))); setTyping(false); onChange(String(k)); }}
      onOpenChange={(open, trigger) => { if (open && trigger !== 'input') setTyping(false); }}
      menuTrigger="focus"
      allowsEmptyCollection
    >
      <Label className={labelClassName}>{label}</Label>
      <div className="combo__field">
        <Input className="combo__input" onFocus={(e) => e.currentTarget.select()} />
        <Button className="combo__button" aria-label={`Show all ${label.toLowerCase()} options`}><Icon name="chevronDown" className="select__chevron" /></Button>
      </div>
      <Popover className="menu select__list combo__list" offset={4}>
        <ListBox className="select__options" renderEmptyState={() => <p className="combo__empty">{emptyText}</p>}>
          {(o: ComboOption) => (
            <ListBoxItem id={o.id} textValue={o.label} className={({ isSelected }) => `menu__item${isSelected ? ' is-selected' : ''}`}>
              {({ isSelected }) => (
                <>
                  <span className="menu__text">{o.label}</span>
                  {o.end && <span className="combo__end">{o.end}</span>}
                  {isSelected && <Icon name="check" className="menu__end" />}
                </>
              )}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </AriaComboBox>
  );
}
