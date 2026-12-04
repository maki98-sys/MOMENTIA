import { AuthScreen } from '../src/components/auth-screen';
import { sendPasswordReset } from '../src/auth/firebase-auth';

export default function ForgotPasswordScreen() {
  return <AuthScreen mode="reset" onSubmit={async email => sendPasswordReset(email)} />;
}
