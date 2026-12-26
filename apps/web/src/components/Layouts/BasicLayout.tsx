import { type ReactNode, useEffect, useState } from "react";
import { ClassroomNotice } from "../ClassroomStatus";
import Header from "./Header";
import Footer from "./Footer";
import FloatingChat from "../AIComponents/FloatingChat";

// Temporarily disabled while the floating AI helper is being revised.
const FLOATING_AI_HELPER_ENABLED = false;

interface Props {
  children?: ReactNode;
  loading?: boolean;
  constrainWidth?: boolean;
}

const BasicLayout: React.FC<Props> = ({ children, constrainWidth = false }: Props) => {
  const [isSmallScreen, setIsSmallScreen] = useState(false);

  useEffect(() => {
    const checkScreenSize = () => {
      setIsSmallScreen(window.innerWidth < 640); // 640px is sm breakpoint in Tailwind
    };

    checkScreenSize();
    window.addEventListener("resize", checkScreenSize);

    return () => window.removeEventListener("resize", checkScreenSize);
  }, []);

  return (
    <>
      <Header />
      <div className="flex flex-row w-full min-h-screen bg-ui-bg sm:pt-16 pt-32 pb-12">
        <main
          className="flex-grow py-2 flex flex-col"
          style={{
            minWidth: constrainWidth ? 0 : undefined,
            margin: isSmallScreen ? "0px 10px 20px 10px" : "0px 20px 20px 20px",
          }}
        >
          <ClassroomNotice />
          {children}
        </main>
      </div>
      <Footer />
      {FLOATING_AI_HELPER_ENABLED && <FloatingChat />}
    </>
  );
};

export default BasicLayout;
