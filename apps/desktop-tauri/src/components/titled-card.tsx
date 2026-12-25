import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@rumik/web-ui";

const styles = stylex.create({
  heading: { fontSize: "inherit", fontWeight: "inherit", lineHeight: "inherit", margin: 0 },
});

/** The shared card with its title as a real level-2 heading. */
export function TitledCard({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 {...stylex.props(styles.heading)}>{title}</h2>
        </CardTitle>
        {description === undefined ? null : <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
