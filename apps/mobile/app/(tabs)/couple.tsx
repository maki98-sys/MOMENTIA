import { CachedSpacesScreen } from '../../src/components/cached-spaces-screen';

export default function CoupleScreen() {
  return <CachedSpacesScreen
    type="COUPLE"
    eyebrow="MOMENTIA / PAREJAS"
    title="Un espacio de dos"
    description="Un diario privado para guardar fechas, fotografías y pequeños momentos compartidos."
    icon="♡"
    emptyTitle="Un recuerdo a la vez"
    emptyDescription="Cuando tu invitación de pareja sea aceptada y la membresía esté activa, el espacio aparecerá aquí. El contenido cifrado del diario no se muestra en esta lista."
  />;
}
