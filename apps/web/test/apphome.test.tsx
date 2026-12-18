import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AppHome } from "../src/guest/AppHome";

afterEach(() => {
  cleanup();
  localStorage.clear();
});
const page = () => render(
  <MemoryRouter initialEntries={["/"]}>
    <Routes>
      <Route path="/" element={<AppHome />} />
      <Route path="/r/:slug/t/:token" element={<div>menu page</div>} />
    </Routes>
  </MemoryRouter>,
);

describe("guest app home", () => {
  it("refuses links that aren't a restaurant", () => {
    page();
    fireEvent.change(screen.getByLabelText(/paste the restaurant's link/), { target: { value: "https://evil.example/app/settings" } });
    fireEvent.click(screen.getByText("Open"));
    expect(screen.getByRole("alert").textContent).toMatch(/isn't a Parosa restaurant link/);
  });

  it("asks before opening a restaurant on another server, then remembers it", () => {
    page();
    fireEvent.change(screen.getByLabelText(/paste the restaurant's link/), { target: { value: "https://pos.cafe.in/r/spice-route/t/Abc123xyz_45" } });
    fireEvent.click(screen.getByText("Open"));
    expect(screen.getByText(/runs Parosa on its own server at/)).toBeTruthy();
    expect(screen.getByText("pos.cafe.in")).toBeTruthy();
    fireEvent.click(screen.getAllByText("Open").at(-1)!);
    expect(screen.getByText("menu page")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("parosa.recent")!)[0]).toMatchObject({ server: "https://pos.cafe.in", name: "spice-route" });
  });
});
