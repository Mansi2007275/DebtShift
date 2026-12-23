import { MotionConfig } from "framer-motion";
import { BrowserRouter, Route, Routes } from "react-router";
import { Layout } from "./components/Layout";
import { ModeProvider } from "./lib/mode-context";
import { Home } from "./pages/Home";
import { Live } from "./pages/Live";
import { NotFound } from "./pages/NotFound";
import { Prs } from "./pages/Prs";
import { Report } from "./pages/Report";
import { Safety } from "./pages/Safety";

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ModeProvider>
        <BrowserRouter basename={import.meta.env.BASE_URL}>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<Home />} />
              <Route path="live" element={<Live />} />
              <Route path="report" element={<Report />} />
              <Route path="prs" element={<Prs />} />
              <Route path="safety" element={<Safety />} />
              <Route path="*" element={<NotFound />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </ModeProvider>
    </MotionConfig>
  );
}
