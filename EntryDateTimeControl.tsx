import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useContext } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SessionActivity } from './sessionActivity';
import { COLORS } from './theme';

export function EntryDateTimeControl({ value, disabled, onChange }: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const activity = useContext(SessionActivity);
  const date = new Date(value.includes('T') ? value : value.replace(' ', 'T'));
  const selected = Number.isNaN(date.getTime()) ? new Date() : date;
  const pad = (part: number) => String(part).padStart(2, '0');
  const dateText = `${selected.getFullYear()}-${pad(selected.getMonth() + 1)}-${pad(selected.getDate())}`;
  const timeText = `${pad(selected.getHours())}:${pad(selected.getMinutes())}`;

  function apply(mode: 'date' | 'time', picked: Date) {
    activity();
    const next = new Date(selected);
    if (mode === 'date') next.setFullYear(picked.getFullYear(), picked.getMonth(), picked.getDate());
    else next.setHours(picked.getHours(), picked.getMinutes(), 0, 0);
    onChange(`${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())} ${pad(next.getHours())}:${pad(next.getMinutes())}`);
  }

  function openPicker(mode: 'date' | 'time') {
    if (disabled) return;
    activity();
    DateTimePickerAndroid.open({
      value: selected,
      mode,
      is24Hour: true,
      onValueChange: (_event, picked) => apply(mode, picked),
    });
  }

  return (
    <View style={styles.fields}>
      {Platform.OS === 'android' ? (
        <>
          <Pressable accessibilityRole="button" accessibilityLabel={`Date d’entrée : ${dateText}`} disabled={disabled}
            onPress={() => openPicker('date')} style={styles.field}>
            <Text style={styles.value}>{dateText}</Text>
            <Text style={styles.chevron}>⌄</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={`Heure d’entrée : ${timeText}`} disabled={disabled}
            onPress={() => openPicker('time')} style={styles.field}>
            <Text style={styles.value}>{timeText}</Text>
            <Text style={styles.chevron}>⌄</Text>
          </Pressable>
        </>
      ) : (
        <>
          <View style={styles.iosField}>
            <DateTimePicker accessibilityLabel="Date d’entrée" value={selected} mode="date" display="compact"
              locale="fr-FR" disabled={disabled} onValueChange={(_event, picked) => apply('date', picked)} />
          </View>
          <View style={styles.iosField}>
            <DateTimePicker accessibilityLabel="Heure d’entrée" value={selected} mode="time" display="compact"
              locale="fr-FR" disabled={disabled} onValueChange={(_event, picked) => apply('time', picked)} />
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fields: { flexDirection: 'row', gap: 8 },
  field: {
    flex: 1, minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 12, backgroundColor: COLORS.white, borderColor: COLORS.border,
    borderWidth: 1, borderRadius: 12,
  },
  iosField: {
    flex: 1, minHeight: 46, justifyContent: 'center', paddingHorizontal: 8,
    backgroundColor: COLORS.white, borderColor: COLORS.border, borderWidth: 1, borderRadius: 12,
  },
  value: { color: COLORS.ink, fontSize: 14 },
  chevron: { color: COLORS.orangeDark, fontSize: 18, fontWeight: '800' },
});
