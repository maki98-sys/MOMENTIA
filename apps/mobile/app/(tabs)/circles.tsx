import { CachedSpacesScreen } from '../../src/components/cached-spaces-screen';

export default function CirclesScreen() {
  return <CachedSpacesScreen
    type="CIRCLE"
    eyebrow="MOMENTIA / CÍRCULOS"
    title="Tu gente, en privado"
    description="Crea espacios para familia y amistades con álbumes y permisos por miembro."
    icon="◎"
    emptyTitle="Todavía no tienes círculos"
    emptyDescription="Los círculos en los que tengas membresía activa aparecerán aquí, incluso cuando no haya conexión."
  />;
}
