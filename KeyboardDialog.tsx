import { useEffect, type ReactNode } from 'react';
import { BackHandler, Modal, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export function KeyboardDialog({ children, onClose, visible = true }: {
  children: ReactNode;
  onClose: () => void;
  visible?: boolean;
}) {
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (Platform.OS !== 'android' || !visible) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [onClose, visible]);

  if (!visible) return null;
  if (Platform.OS === 'android') {
    // Keep forms in the activity window that resizes for the Android keyboard.
    return <View style={[styles.overlay, { top: insets.top, bottom: insets.bottom }]}>{children}</View>;
  }
  return <Modal transparent animationType="slide" onRequestClose={onClose}>{children}</Modal>;
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, zIndex: 1 },
});
