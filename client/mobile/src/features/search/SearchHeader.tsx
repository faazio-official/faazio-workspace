import React, { memo, useState } from 'react';
import { View, TouchableOpacity, StyleSheet, type TextInput } from 'react-native';
import { ChevronLeft, Search, X, Mic, Square } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AppTextInput from '@/components/AppTextInput';
import { hs, ms, vs } from '@/utils/responsive';
import { SPACE } from '@/theme/spacing';
import { semantic } from '@/theme/brandTokens';

interface SearchHeaderProps {
  onBack: () => void;
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  /** Forwarded ref to the underlying text input (autofocus from parent). */
  inputRef?: React.RefObject<TextInput | null>;
  /** Called on the keyboard search/return action. */
  onSubmit?: () => void;
  /** Brand accent used for the focused-pill border tint. */
  accentColor?: string;
  /** Optional voice search; the mic button is hidden when omitted. */
  onVoicePress?: () => void;
  /** True while the microphone is listening — the mic becomes a stop control. */
  voiceListening?: boolean;
}

/**
 * Shared search header — back chevron (left) beside a pill search bar. The bar
 * carries an X clear button on the right that is disabled while the input is
 * empty and becomes active once the user types. While focused, the pill gets a
 * thin accent-colored border tint.
 */
const SearchHeader = memo(function SearchHeader({
  onBack,
  value,
  onChangeText,
  placeholder = 'Search…',
  inputRef,
  onSubmit,
  accentColor = semantic.info,
  onVoicePress,
  voiceListening = false,
}: SearchHeaderProps) {
  const insets = useSafeAreaInsets();
  const hasText = value.length > 0;
  const [focused, setFocused] = useState(false);

  return (
    <View style={[styles.bar, { paddingTop: insets.top + vs(6) }]}>
      <TouchableOpacity
        onPress={onBack}
        style={styles.backBtn}
        hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
        accessibilityRole="button"
        accessibilityLabel="Go back"
      >
        <ChevronLeft size={ms(24)} color="#111827" strokeWidth={2.4} />
      </TouchableOpacity>

      <View style={[styles.searchPill, focused && { borderColor: accentColor }]}>
        <Search size={ms(18)} color="#94A3B8" strokeWidth={2.2} />
        <AppTextInput
          ref={inputRef}
          style={styles.searchInput}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor="#94A3B8"
          autoCorrect={false}
          returnKeyType="search"
          onSubmitEditing={onSubmit}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        />
        {onVoicePress ? (
          <TouchableOpacity
            onPress={onVoicePress}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            style={[styles.voiceBtn, voiceListening && { backgroundColor: accentColor }]}
            accessibilityRole="button"
            accessibilityLabel={voiceListening ? 'Stop voice search' : 'Search by voice'}
            accessibilityState={{ selected: voiceListening }}
          >
            {voiceListening ? (
              <Square size={ms(12)} color="#FFFFFF" strokeWidth={2.6} fill="#FFFFFF" />
            ) : (
              <Mic size={ms(17)} color="#4B5563" strokeWidth={2.2} />
            )}
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          onPress={() => onChangeText('')}
          disabled={!hasText}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          style={styles.clearBtn}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          accessibilityState={{ disabled: !hasText }}
        >
          <X size={ms(16)} color={hasText ? '#111827' : '#D1D5DB'} strokeWidth={2.4} />
        </TouchableOpacity>
      </View>
    </View>
  );
});

export default SearchHeader;

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(10),
    paddingHorizontal: hs(12),
    paddingBottom: SPACE.BLOCK,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#EFEFEF',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
  },
  backBtn: {
    width: ms(40),
    height: vs(40),
    borderRadius: ms(20),
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchPill: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: hs(8),
    height: vs(42),
    paddingHorizontal: hs(14),
    borderRadius: 999,
    backgroundColor: '#F5F5F5',
    borderWidth: 1,
    borderColor: '#E5E5E5',
  },
  searchInput: {
    flex: 1,
    fontSize: ms(13),
    color: '#111827',
    paddingVertical: 0,
    height: vs(26),
    textAlignVertical: 'center',
  },
  clearBtn: {
    width: ms(22),
    height: vs(22),
    borderRadius: ms(11),
    alignItems: 'center',
    justifyContent: 'center',
  },
  voiceBtn: {
    width: ms(26),
    height: vs(26),
    borderRadius: ms(13),
    alignItems: 'center',
    justifyContent: 'center',
  },
});
