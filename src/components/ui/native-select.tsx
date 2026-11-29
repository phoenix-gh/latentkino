import * as React from 'react';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from './select';
import './select.css';

type OptionProps = React.ComponentProps<'option'>;
type OptionGroupProps = React.ComponentProps<'optgroup'>;
type SelectProps = Omit<React.ComponentProps<'select'>, 'size' | 'multiple' | 'ref'> & {
  size?: 'sm' | 'default';
  selectedLabel?: React.ReactNode;
};
type SelectOption = {
  value: string;
  label: React.ReactNode;
  text: string;
  disabled: boolean;
  selected: boolean;
  group?: string;
};

function optionText(children: React.ReactNode): string {
  return React.Children.toArray(children)
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number') return String(child);
      if (React.isValidElement<{ children?: React.ReactNode }>(child)) {
        return optionText(child.props.children);
      }
      return '';
    })
    .join('');
}

function collectOptions(
  children: React.ReactNode,
  group?: string,
  groupDisabled = false,
): SelectOption[] {
  return React.Children.toArray(children).flatMap((child): SelectOption[] => {
    if (!React.isValidElement<OptionProps & OptionGroupProps>(child)) return [];
    if (child.type === React.Fragment)
      return collectOptions(child.props.children, group, groupDisabled);
    if (child.type === 'optgroup' || child.type === NativeSelectOptGroup) {
      return collectOptions(
        child.props.children,
        child.props.label,
        groupDisabled || !!child.props.disabled,
      );
    }
    if (child.type !== 'option' && child.type !== NativeSelectOption) return [];
    const text = optionText(child.props.children);
    return [
      {
        value: String(child.props.value ?? text),
        label: child.props.children,
        text,
        disabled: groupDisabled || !!child.props.disabled,
        selected: !!child.props.selected,
        group,
      },
    ];
  });
}

/** 保留业务表单的 value/onChange 约定，展开、焦点与键盘操作统一由框架负责。 */
function NativeSelect({
  className,
  selectedLabel,
  size = 'default',
  children,
  value,
  defaultValue,
  onChange,
  disabled,
  required,
  name,
  form,
  autoComplete,
  ...props
}: SelectProps) {
  const options = collectOptions(children);
  const [uncontrolledValue, setUncontrolledValue] = React.useState(() =>
    String(
      defaultValue ?? options.find((option) => option.selected)?.value ?? options[0]?.value ?? '',
    ),
  );
  const requestedValue = value === undefined ? uncontrolledValue : String(value);
  const selectedOption = options.find((option) => option.value === requestedValue) ?? options[0];
  const selectedValue = selectedOption?.value ?? '';

  function changeValue(nextValue: string | null, eventDetails?: { reason?: string }) {
    if (nextValue === null) return;
    // Base UI 在当前选中的选项被移除时会以 reason === 'none' 触发内部回退到初始值；
    // 受控下拉框的回退值由业务状态决定，不能把它当作用户主动选择。
    if (value !== undefined && eventDetails?.reason === 'none') return;
    if (value === undefined) setUncontrolledValue(nextValue);
    // 事件值使用独立快照，异步离开确认期间不会因控件重渲染而改变。
    const target = { value: nextValue, name: name ?? '' };
    onChange?.({ target, currentTarget: target } as React.ChangeEvent<HTMLSelectElement>);
  }

  const groups = Array.from(new Set(options.map((option) => option.group)));

  return (
    <div className="studio-select-wrapper" data-slot="native-select-wrapper">
      <Select
        items={options.map((option) => ({ value: option.value, label: option.label }))}
        value={selectedValue}
        onValueChange={changeValue}
        disabled={disabled}
        required={required}
        name={name}
        form={form}
        autoComplete={autoComplete}
      >
        <SelectTrigger
          {...(props as React.ComponentProps<typeof SelectTrigger>)}
          size={size}
          data-value={selectedValue}
          className={className}
          title={props.title ?? selectedOption?.text}
        >
          <SelectValue>{selectedLabel ?? selectedOption?.label}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {groups.map((group, index) => (
            <SelectGroup key={group ?? `ungrouped-${index}`}>
              {group && <SelectLabel>{group}</SelectLabel>}
              {options
                .filter((option) => option.group === group)
                .map((option) => (
                  <SelectItem
                    key={option.value}
                    value={option.value}
                    data-value={option.value}
                    disabled={option.disabled}
                    label={option.text}
                  >
                    {option.label}
                  </SelectItem>
                ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

// 声明式选项只由上面的兼容层读取，不生成浏览器原生选择控件。
function NativeSelectOption(_props: OptionProps) {
  return null;
}
function NativeSelectOptGroup(_props: OptionGroupProps) {
  return null;
}

export { NativeSelect, NativeSelectOptGroup, NativeSelectOption };
