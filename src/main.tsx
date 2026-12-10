import ReactDOM from "react-dom/client";
import App from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { DataGate } from "./components/DataGate";
import { prefetchSettings } from "./lib/settings";
import { installAppClose } from "./lib/appClose";
import { installUnhandledRejection } from "./lib/unhandled";

// Los ajustes se piden ya, en paralelo con el estado de la carpeta cifrada que consulta DataGate.
prefetchSettings();
// Promesas rechazadas sin `catch`: se registran sin el texto del error (puede traer datos de la sesión).
installUnhandledRejection();
// Confirmación al cerrar la app: escucha desde antes de montar (con la carpeta cifrada bloqueada sale directo).
installAppClose();

// Sin StrictMode: el doble montaje en desarrollo abriría cada conexión dos veces.
// ErrorBoundary: un error al dibujar muestra la pantalla de recuperación en vez de una ventana en blanco.
// DataGate: con la carpeta portable cifrada, la app no se monta hasta desbloquear (ver lib/dataCrypt.ts).
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <ErrorBoundary>
    <DataGate>
      <App />
    </DataGate>
  </ErrorBoundary>,
);
