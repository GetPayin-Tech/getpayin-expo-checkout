import { Fragment, useCallback } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { billingFormRows } from '../sheet/billingForm';
import type { BillingFields, BillingFormRow } from '../sheet/billingForm';
import type { BillingCountry } from '../sheet/billingCountries';
import { defaultBillingCountries } from '../sheet/billingCountries';
import { sheetStyle } from '../sheet/sheetStyle';
import type { PaymentSheetStyle } from '../sheet/sheetStyle';
import type { PaymentSheetStrings } from '../sheet/sheetStrings';

/** What the billing form is given. */
export interface BillingFormViewProps {
  /** What the payer has answered so far. */
  readonly fields: BillingFields;

  /** Called with the answers after a change, so the sheet can re-read whether it can charge. */
  readonly onChange: (fields: BillingFields) => void;

  /** The countries the payer may choose from. */
  readonly countries?: readonly BillingCountry[];

  /** How the sheet is drawn. */
  readonly style?: PaymentSheetStyle;

  /** Every word it says. */
  readonly strings?: PaymentSheetStrings;

  /** Opens a list for a row the payer chooses from rather than types into. */
  readonly onChoose?: (
    row: BillingFormRow,
    options: readonly { code: string; name: string }[],
  ) => void;
}

/**
 * The billing address, drawn as one box of rows the way a card form is.
 *
 * Drawn here rather than on the hosted page because none of it is cardholder data, and a
 * payer typing an address wants their own keyboard, their own autofill and their own
 * language.
 *
 * Which rows there are, and what they are called, is decided by `billingFormRows`: a
 * Canadian is asked for a province, and only an American for a ZIP.
 */
export function BillingFormView(props: BillingFormViewProps): React.JSX.Element {
  const { fields, onChange, countries, style, strings, onChoose } = props;
  const look = sheetStyle(style);
  const rows = billingFormRows(fields, strings);

  const choices = useCallback(
    (row: BillingFormRow): readonly { code: string; name: string }[] =>
      row.field === 'country' ? (countries ?? defaultBillingCountries) : (row.options ?? []),
    [countries],
  );

  return (
    <View
      style={[
        styles.box,
        { backgroundColor: look.surface, borderColor: look.border, borderRadius: look.radius },
      ]}
    >
      {rows.map((row, index) => (
        <Fragment key={row.field}>
          {index > 0 ? <View style={[styles.line, { backgroundColor: look.border }]} /> : null}
          {row.options === undefined && row.field !== 'country' ? (
            <TextInput
              value={row.value}
              placeholder={row.label}
              placeholderTextColor={look.placeholder}
              onChangeText={(text) => onChange({ ...fields, [row.field]: text })}
              style={[styles.input, { color: look.text, height: look.rowHeight }]}
            />
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={() => onChoose?.(row, choices(row))}
              style={[styles.picker, { height: look.rowHeight + 12 }]}
            >
              <Text style={[styles.label, { color: look.mutedText }]}>{row.label}</Text>
              <Text style={[styles.chosen, { color: look.text }]} numberOfLines={1}>
                {choices(row).find((option) => option.code === row.value)?.name ?? row.value}
              </Text>
            </Pressable>
          )}
        </Fragment>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, overflow: 'hidden', width: '100%' },
  chosen: { fontSize: 16 },
  input: { fontSize: 16, paddingHorizontal: 12 },
  label: { fontSize: 12 },
  line: { height: 1, width: '100%' },
  picker: { justifyContent: 'center', paddingHorizontal: 12 },
});
