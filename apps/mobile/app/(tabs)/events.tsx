import { CachedSpacesScreen } from '../../src/components/cached-spaces-screen';

export default function EventsScreen() {
  return <CachedSpacesScreen
    type="EVENT"
    eyebrow="MOMENTIA / EVENTOS"
    title="Recuerdos compartidos"
    description="Reúne las fotos de cumpleaños, viajes, bodas y encuentros en un álbum colaborativo."
    icon="▧"
    emptyTitle="Todavía no tienes eventos"
    emptyDescription="Cuando formes parte de un evento, aparecerá aquí. La lista utiliza tu copia autorizada y se puede actualizar al recuperar conexión."
  />;
}
