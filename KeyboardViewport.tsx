import { useContext, type ReactNode } from 'react';
import { KeyboardAvoidingView, type StyleProp, type ViewStyle } from 'react-native';
import { SessionActivity } from './sessionActivity';

export type KeyboardViewportProps = {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  modal?: boolean;
  hideAccessibility?: boolean;
};

export function KeyboardViewport({ children, style, hideAccessibility }: KeyboardViewportProps) {
  const recordActivity = useContext(SessionActivity);
  return (
    <KeyboardAvoidingView behavior="padding" style={style}
      onTouchStart={recordActivity} onTouchEnd={recordActivity}
      importantForAccessibility={hideAccessibility ? 'no-hide-descendants' : 'auto'}>
      {children}
    </KeyboardAvoidingView>
  );
}
