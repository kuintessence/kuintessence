import { useTranslation } from "react-i18next";
import { setLang } from "../lib/i18n";
import { NativeSelect } from "./ui/native-select";

export function LanguageSelect() {
  const { t, i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language ?? "zh";
  return (
    <label className="flex flex-wrap items-center gap-3 text-sm font-medium">
      {t("settings.interfaceLanguage")}
      <NativeSelect
        className="w-auto"
        value={language.startsWith("en") ? "en" : "zh"}
        onChange={(event) => {
          const value = event.target.value;
          if (value === "en" || value === "zh") setLang(value);
        }}
      >
        <option value="zh" lang="zh">
          简体中文
        </option>
        <option value="en" lang="en">
          English
        </option>
      </NativeSelect>
    </label>
  );
}
