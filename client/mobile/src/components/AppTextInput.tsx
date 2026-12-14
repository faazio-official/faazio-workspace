import React from 'react';
import { TextInput } from 'react-native';
import type { TextInputProps } from 'react-native';
import { containsTamil, resolveTextStyle } from '@/theme/fonts';
import { useLanguageStore } from '@/state/languageStore';
import { translateUi } from '@/lib/i18n';

const AppTextInput = React.forwardRef<TextInput, TextInputProps>(function AppTextInput(
  { style, value, placeholder, ...props },
  ref,
) {
  const language = useLanguageStore((s) => s.language);
  // The placeholder is chrome the app authors, so it follows the selected language; a field's value
  // is the shopper's own input (or a server name) and is never translated.
  const translatedPlaceholder =
    language !== 'en' && typeof placeholder === 'string'
      ? translateUi(placeholder, language)
      : placeholder;
  const useTamil =
    language === 'ta' ||
    (typeof value === 'string' && containsTamil(value)) ||
    (typeof translatedPlaceholder === 'string' && containsTamil(translatedPlaceholder));

  return (
    <TextInput
      ref={ref}
      {...props}
      value={value}
      placeholder={translatedPlaceholder}
      style={resolveTextStyle(style, useTamil)}
    />
  );
});

AppTextInput.displayName = 'AppTextInput';

export default AppTextInput;
