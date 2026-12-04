import { AuthScreen } from '../src/components/auth-screen';
import { signUpWithEmail } from '../src/auth/firebase-auth';

export default function SignUpScreen() {
  return <AuthScreen mode="sign-up" onSubmit={signUpWithEmail} />;
}
