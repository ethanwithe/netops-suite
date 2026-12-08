import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";

/**
 * Hace que «Atrás» (botón del celular, de la laptop o del navegador) cierre primero lo que está abierto encima
 * (vista previa, ventana, panel) en vez de saltar a otra pantalla. Al abrirse agrega un paso al historial;
 * al cerrarse desde la propia pantalla ese paso se quita.
 */
export function useBackClose(open: boolean, onClose: () => void, key = "ov"): void {
  const nav = useNavigate();
  const loc = useLocation();
  const pushed = useRef(false);
  const armed = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (open && !pushed.current) {
      pushed.current = true;
      nav(loc.pathname + loc.search, { state: { ...(loc.state as object | null), [key]: true } });
    } else if (!open && pushed.current) {
      pushed.current = false;
      armed.current = false;
      if ((window.history.state?.usr as Record<string, unknown> | undefined)?.[key]) nav(-1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    const has = !!(loc.state as Record<string, unknown> | null)?.[key];
    if (has) armed.current = true;
    else if (armed.current) {
      armed.current = false;
      if (pushed.current) { pushed.current = false; close.current(); }
    }
  }, [loc, key]);
}
