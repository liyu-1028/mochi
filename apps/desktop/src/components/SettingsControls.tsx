/**
 * SettingsControls —— 设置界面统一表单原语（分组卡片、开关行、滑块行）。
 *
 * 保证 5 个设置 tab 使用一致的视觉词汇、间距、键盘焦点与对齐方式。
 */
import type { ReactNode } from "react";

interface SettingsGroupProps {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}

export function SettingsGroup({ title, action, children }: SettingsGroupProps) {
  return (
    <section className="s-group">
      <div className="s-group__head">
        <h3 className="s-group__title">{title}</h3>
        {action ? <div className="s-group__action">{action}</div> : null}
      </div>
      <div className="s-card">{children}</div>
    </section>
  );
}

interface SettingsToggleRowProps {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

export function SettingsToggleRow({
  label,
  hint,
  checked,
  disabled = false,
  onChange,
}: SettingsToggleRowProps) {
  return (
    <label className={`s-row s-row--toggle${disabled ? " s-row--disabled" : ""}`}>
      <span className="s-row__copy">
        <span className="s-row__label">{label}</span>
        {hint ? <span className="s-row__hint">{hint}</span> : null}
      </span>
      <input
        type="checkbox"
        role="switch"
        className="s-switch"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

interface SettingsSliderRowProps {
  label: string;
  valueText: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  disabled?: boolean;
  hint?: string;
  onChange: (value: number) => void;
}

export function SettingsSliderRow({
  label,
  valueText,
  min,
  max,
  step = 1,
  value,
  disabled = false,
  hint,
  onChange,
}: SettingsSliderRowProps) {
  return (
    <label className={`s-row s-row--slider${disabled ? " s-row--disabled" : ""}`}>
      <span className="s-row__slider-head">
        <span className="s-row__label">{label}</span>
        <span className="s-row__value">{valueText}</span>
      </span>
      <input
        type="range"
        className="s-range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint ? <span className="s-row__hint">{hint}</span> : null}
    </label>
  );
}
