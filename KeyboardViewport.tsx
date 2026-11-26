import type { ReactNode } from 'react';
import { KeyboardAvoidingView, type StyleProp, type ViewStyle } from 'react-native';

export type KeyboardViewportProps = {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  modal?: boolean;
  hideAccessibility?: boolean;
};

export function KeyboardViewport({ children, style, hideAccessibility }: KeyboardViewportProps) {
  return (
    <KeyboardAvoidingView behavior="padding" style={style}
      importantForAccessibility={hideAccessibility ? 'no-hide-descendants' : 'auto'}>
      {children}
    </KeyboardAvoidingView>
  );
}
