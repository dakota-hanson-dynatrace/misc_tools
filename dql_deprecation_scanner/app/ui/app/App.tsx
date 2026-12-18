import { PageLayout } from "@dynatrace/strato-components/layouts";
import React from "react";
import { Route, Routes } from "react-router-dom";
import { Header } from "./components/Header";
import { Findings } from "./pages/Findings";

export const App = () => (
  <PageLayout>
    <PageLayout.Header>
      <Header />
    </PageLayout.Header>
    <PageLayout.Content>
      <Routes>
        <Route path="/" element={<Findings />} />
      </Routes>
    </PageLayout.Content>
  </PageLayout>
);
