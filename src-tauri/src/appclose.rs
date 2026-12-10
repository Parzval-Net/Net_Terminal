//! Confirmación al cerrar la app (⌘Q, la X de la ventana, Alt+F4, menú Salir).
//!
//! El backend detiene el cierre y le pregunta a la interfaz, que muestra el mismo aviso que al
//! cerrar varias pestañas (o cierra directo si no hay nada activo). La app debe poder cerrarse
//! siempre: si la interfaz no acusa recibo en `GRACE`, la solicitud siguiente sale sin preguntar.
//! El reinicio de una actualización no pasa por aquí (Tauri no permite detenerlo).

use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// Plazo para que la interfaz acuse recibo de una solicitud de cierre.
pub const GRACE: Duration = Duration::from_millis(1500);

/// Evento hacia la interfaz con la solicitud de cierre.
pub const EVENT: &str = "app-close-requested";

#[derive(Debug, PartialEq)]
pub enum Decision {
    /// Cerrar ya (aprobado, o la interfaz no responde).
    Allow,
    /// Detener el cierre y preguntar a la interfaz con este número de solicitud.
    Ask(u64),
    /// Detener el cierre: ya hay una pregunta reciente sin respuesta.
    Wait,
}

#[derive(Default)]
struct Inner {
    approved: bool,
    seq: u64,
    /// Última solicitud enviada a la interfaz: número, cuándo y si acusó recibo.
    last: Option<(u64, Instant, bool)>,
}

#[derive(Default)]
pub struct CloseGate(Mutex<Inner>);

impl CloseGate {
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Una solicitud de cierre (ventana, menú o salida pedida al runtime).
    pub fn request(&self, now: Instant) -> Decision {
        let mut g = self.lock();
        if g.approved {
            return Decision::Allow;
        }
        match g.last {
            // La interfaz no respondió a tiempo (colgada o sin cargar): se cierra sin preguntar.
            Some((_, at, false)) if now.saturating_duration_since(at) >= GRACE => {
                g.approved = true;
                Decision::Allow
            }
            Some((_, _, false)) => Decision::Wait,
            _ => {
                g.seq += 1;
                let seq = g.seq;
                g.last = Some((seq, now, false));
                Decision::Ask(seq)
            }
        }
    }

    /// La interfaz recibió la solicitud `seq` (muestra el aviso o decide cerrar).
    pub fn ack(&self, seq: u64) {
        let mut g = self.lock();
        if let Some((s, _, acked)) = g.last.as_mut() {
            if *s == seq {
                *acked = true;
            }
        }
    }

    /// El usuario canceló: la próxima solicitud vuelve a preguntar.
    pub fn cancel(&self, seq: u64) {
        let mut g = self.lock();
        if g.last.is_some_and(|(s, _, _)| s == seq) {
            g.last = None;
        }
    }

    /// El cierre quedó aprobado: las solicitudes siguientes pasan.
    pub fn approve(&self) {
        self.lock().approved = true;
    }
}

/// Lo que corre en el backend y se corta al salir (lo de las pestañas lo suma la interfaz).
#[derive(Serialize, Clone, Default, Debug)]
pub struct Activity {
    /// Servidores en marcha (TFTP, FTP, Syslog, traps…).
    pub servers: Vec<String>,
    pub monitors: usize,
    /// Herramientas en curso (traceroute, iperf, speedtest).
    pub jobs: usize,
    pub scripts: usize,
}

#[derive(Serialize, Clone)]
struct Request {
    seq: u64,
    activity: Activity,
}

fn activity(app: &AppHandle) -> Activity {
    let Some(st) = app.try_state::<crate::AppState>() else {
        return Activity::default();
    };
    Activity {
        servers: st.servers.running(),
        monitors: st.monitor.running().len(),
        jobs: st.jobs.active(),
        scripts: st.scripts.active(),
    }
}

/// Atiende una solicitud de cierre. Devuelve `true` si hay que detenerla (se preguntó o se espera
/// la respuesta) y `false` si el cierre sigue.
pub fn intercept(app: &AppHandle) -> bool {
    let Some(gate) = app.try_state::<CloseGate>() else {
        return false;
    };
    match gate.request(Instant::now()) {
        Decision::Allow => false,
        Decision::Wait => true,
        Decision::Ask(seq) => {
            if app.emit(EVENT, Request { seq, activity: activity(app) }).is_err() {
                // Sin ventana a quien preguntar: se cierra.
                gate.approve();
                return false;
            }
            true
        }
    }
}

/// Cierre aprobado: sale de la app ordenadamente (pasa por `RunEvent::Exit`).
pub fn quit(app: &AppHandle) {
    if let Some(gate) = app.try_state::<CloseGate>() {
        gate.approve();
    }
    app.exit(0);
}

#[tauri::command]
pub fn app_close_ack(seq: u64, gate: tauri::State<'_, CloseGate>) {
    gate.ack(seq)
}

#[tauri::command]
pub fn app_close_cancel(seq: u64, gate: tauri::State<'_, CloseGate>) {
    gate.cancel(seq)
}

#[tauri::command]
pub fn app_quit(app: AppHandle) {
    quit(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_once_then_waits_for_the_answer() {
        let g = CloseGate::default();
        let t0 = Instant::now();
        assert_eq!(g.request(t0), Decision::Ask(1));
        // Doble ⌘Q seguido: no se pregunta dos veces ni se cierra.
        assert_eq!(g.request(t0 + Duration::from_millis(200)), Decision::Wait);
        g.ack(1);
        // Con el aviso a la vista, otra solicitud vuelve a preguntar (la interfaz lo mantiene).
        assert_eq!(g.request(t0 + Duration::from_secs(5)), Decision::Ask(2));
        g.ack(2);
        g.cancel(2);
        assert_eq!(g.request(t0 + Duration::from_secs(6)), Decision::Ask(3));
        g.approve();
        assert_eq!(g.request(t0 + Duration::from_secs(6)), Decision::Allow);
    }

    #[test]
    fn unresponsive_frontend_lets_the_second_request_through() {
        let g = CloseGate::default();
        let t0 = Instant::now();
        assert_eq!(g.request(t0), Decision::Ask(1));
        assert_eq!(g.request(t0 + GRACE), Decision::Allow, "sin acuse en el plazo, sale sin preguntar");
        assert_eq!(g.request(t0 + GRACE), Decision::Allow);
        // Colgada después de mostrar el aviso: la pregunta nueva tampoco se responde.
        let g = CloseGate::default();
        assert_eq!(g.request(t0), Decision::Ask(1));
        g.ack(1);
        assert_eq!(g.request(t0 + Duration::from_secs(10)), Decision::Ask(2));
        assert_eq!(g.request(t0 + Duration::from_secs(12)), Decision::Allow);
    }

    #[test]
    fn stale_ack_or_cancel_does_not_unlock_a_newer_request() {
        let g = CloseGate::default();
        let t0 = Instant::now();
        assert_eq!(g.request(t0), Decision::Ask(1));
        g.ack(1);
        assert_eq!(g.request(t0 + Duration::from_secs(3)), Decision::Ask(2));
        g.ack(1);
        g.cancel(1);
        assert_eq!(g.request(t0 + Duration::from_secs(4)), Decision::Wait);
    }
}
