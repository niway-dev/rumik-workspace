import * as stylex from "@stylexjs/stylex";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  AlertTitle,
  Avatar,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  NativeSelect,
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  Toaster,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@rumik/web-ui";

/**
 * Every shared primitive in each shipped state, to compare with the design system's Controls and
 * Components pages. Hover, pressed and focus come from the pointer and the Tab key.
 */
const styles = stylex.create({
  page: {
    boxSizing: "border-box",
    display: "grid",
    gap: "20px 32px",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    height: "100%",
    alignContent: "start",
    overflow: "auto",
    padding: "20px 24px",
  },
  section: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  heading: { fontSize: "13px", fontWeight: 600, margin: 0 },
  row: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  line: { height: "12px", width: "60%" },
  shortLine: { height: "12px", width: "40%" },
});

const TEAMS = ["Dev", "Design", "Marketing"];
const VARIANTS = [
  ["default", "Primary"],
  ["secondary", "Secondary"],
  ["outline", "Outline"],
  ["ghost", "Ghost"],
  ["destructive", "Destructive"],
  ["publish", "Publish 3"],
  ["link", "Link"],
] as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.heading)}>{title}</h2>
      {children}
    </section>
  );
}

const Row = ({ children }: { children: ReactNode }) => (
  <div {...stylex.props(styles.row)}>{children}</div>
);

function TeamSelect({ label, invalid, disabled }: SelectDemo) {
  return (
    <Select defaultValue="Dev" disabled={disabled}>
      <SelectTrigger aria-label={label} aria-invalid={invalid || undefined}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        {TEAMS.map((team) => (
          <SelectItem key={team} value={team}>
            {team}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

type SelectDemo = { label: string; invalid?: boolean; disabled?: boolean };

export function ControlsScreen() {
  const [checked, setChecked] = useState(true);
  return (
    <TooltipProvider delay={0}>
      <main {...stylex.props(styles.page)}>
        <Section title="Buttons">
          {VARIANTS.map(([variant, label]) => (
            <Row key={variant}>
              <Button variant={variant}>{label}</Button>
              <Button variant={variant} disabled>
                Disabled
              </Button>
            </Row>
          ))}
          <Row>
            <Button size="xs">Extra small</Button>
            <Button size="sm">Small</Button>
            <Button>Default</Button>
            <Button size="lg">Large</Button>
          </Row>
          <Row>
            {(["icon-xs", "icon-sm", "icon", "icon-lg"] as const).map((size) => (
              <Button key={size} size={size} variant="outline" aria-label={`Add (${size})`}>
                +
              </Button>
            ))}
          </Row>
        </Section>

        <Section title="Fields">
          <Field>
            <FieldLabel htmlFor="c-name">Team name</FieldLabel>
            <Input id="c-name" placeholder="Platform" />
            <FieldDescription>Shown in the sidebar.</FieldDescription>
          </Field>
          <Field data-invalid="true">
            <FieldLabel htmlFor="c-key">Team key</FieldLabel>
            <Input id="c-key" defaultValue="DEV" aria-invalid="true" />
            <FieldError>DEV is taken by another team.</FieldError>
          </Field>
          <Input aria-label="Read-only branch prefix" defaultValue="rmk (read-only)" readOnly />
          <Input aria-label="Disabled" defaultValue="Disabled" disabled />
          <Textarea aria-label="Description" defaultValue="Rotate the device key on rejoin." />
          <NativeSelect aria-label="Native select">
            {TEAMS.map((team) => (
              <option key={team}>{team}</option>
            ))}
          </NativeSelect>
          <TeamSelect label="Select" />
          <TeamSelect label="Invalid select" invalid />
          <TeamSelect label="Disabled select" disabled />
          <Combobox items={TEAMS}>
            <ComboboxInput aria-label="Combobox" placeholder="Find a team" />
            <ComboboxContent>
              <ComboboxList>
                {(team: string) => (
                  <ComboboxItem key={team} value={team}>
                    {team}
                  </ComboboxItem>
                )}
              </ComboboxList>
            </ComboboxContent>
          </Combobox>
        </Section>

        <Section title="Choices">
          <Row>
            <Checkbox aria-label="Unchecked" />
            <Checkbox aria-label="Checked" checked={checked} onCheckedChange={setChecked} />
            <Checkbox aria-label="Mixed" indeterminate />
            <Checkbox aria-label="Disabled" disabled />
            <Checkbox aria-label="Disabled and checked" disabled defaultChecked />
            <Checkbox aria-label="Invalid" aria-invalid="true" />
          </Row>

          <h2 {...stylex.props(styles.heading)}>Switches</h2>
          <Row>
            <Switch aria-label="Off" />
            <Switch aria-label="On" defaultChecked />
            <Switch aria-label="Disabled off" disabled />
            <Switch aria-label="Disabled on" disabled defaultChecked />
          </Row>

          <h2 {...stylex.props(styles.heading)}>Popups</h2>
          <Row>
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="outline">Menu</Button>} />
              <DropdownMenuContent>
                <DropdownMenuGroup>
                  <DropdownMenuLabel>View</DropdownMenuLabel>
                  <DropdownMenuItem>
                    Board <DropdownMenuShortcut>⌘1</DropdownMenuShortcut>
                  </DropdownMenuItem>
                  <DropdownMenuItem>
                    List <DropdownMenuShortcut>⌘2</DropdownMenuShortcut>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuCheckboxItem checked>Show private drafts</DropdownMenuCheckboxItem>
                <DropdownMenuItem disabled>Show sub-issues</DropdownMenuItem>
                <DropdownMenuItem variant="destructive">Archive issue</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Popover>
              <PopoverTrigger render={<Button variant="outline">Popover</Button>} />
              <PopoverContent>
                <PopoverTitle>Branch name</PopoverTitle>
                <PopoverDescription>PRs that name it link to DEV-11.</PopoverDescription>
              </PopoverContent>
            </Popover>
            <Tooltip>
              <TooltipTrigger render={<Button variant="outline">Tooltip</Button>} />
              <TooltipContent>Create issue (C)</TooltipContent>
            </Tooltip>
            <Button
              variant="outline"
              onClick={() =>
                toast("Issue created", { description: "DEV-42 · Rotate device keys on rejoin" })
              }
            >
              Toast
            </Button>
          </Row>
          <Row>
            <Dialog>
              <DialogTrigger render={<Button variant="outline">Dialog</Button>} />
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Move issue</DialogTitle>
                  <DialogDescription>A select and a tooltip inside a dialog.</DialogDescription>
                </DialogHeader>
                <TeamSelect label="Move to team" />
                <Tooltip>
                  <TooltipTrigger render={<Button variant="outline">Why move?</Button>} />
                  <TooltipContent>The issue gets the other team's key.</TooltipContent>
                </Tooltip>
              </DialogContent>
            </Dialog>
            <AlertDialog>
              <AlertDialogTrigger render={<Button variant="outline">Alert dialog</Button>} />
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Discard your private draft?</AlertDialogTitle>
                  <AlertDialogDescription>
                    3 changes that only you can see will be deleted.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Keep draft</AlertDialogCancel>
                  <AlertDialogAction variant="destructive">Discard 3 changes</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            <Sheet>
              <SheetTrigger render={<Button variant="outline">Sheet</Button>} />
              <SheetContent>
                <SheetHeader>
                  <SheetTitle>DEV-11</SheetTitle>
                  <SheetDescription>Tiered sync subscriptions.</SheetDescription>
                </SheetHeader>
              </SheetContent>
            </Sheet>
          </Row>

          <h2 {...stylex.props(styles.heading)}>Badge and avatar</h2>
          <Row>
            <Badge>Default</Badge>
            <Badge variant="secondary">Secondary</Badge>
            <Badge variant="outline">Outline</Badge>
            <Badge variant="destructive">Destructive</Badge>
          </Row>
          <Row>
            <Avatar name="Cris S." />
            <Avatar name="Mika K." />
            <Avatar name={null} />
          </Row>
          <Skeleton style={styles.line} />
          <Skeleton style={styles.shortLine} />
        </Section>

        <Section title="Table">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Member</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Last active</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell>Cris S.</TableCell>
                <TableCell>Owner</TableCell>
                <TableCell>now</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>Mika K.</TableCell>
                <TableCell>Member</TableCell>
                <TableCell>2 h ago</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Section>

        <Section title="Card and alerts">
          <Card>
            <CardHeader>
              <CardTitle>Core Sync</CardTitle>
              <CardDescription>8 open issues</CardDescription>
            </CardHeader>
            <CardContent>Next: tiered subscriptions.</CardContent>
          </Card>
          <Alert>
            <AlertTitle>Offline · 4 queued</AlertTitle>
            <AlertDescription>Writes stay on this device and replay in order.</AlertDescription>
          </Alert>
          <Alert variant="destructive">
            <AlertTitle>2 changes were rejected</AlertTitle>
            <AlertDescription>The server refused them: DEV-7 was archived.</AlertDescription>
          </Alert>
        </Section>

        <Section title="Accordion and empty">
          <Accordion defaultValue={["sync"]}>
            <AccordionItem value="sync">
              <AccordionTrigger>How does sync work?</AccordionTrigger>
              <AccordionContent>Writes apply locally first, then replay.</AccordionContent>
            </AccordionItem>
            <AccordionItem value="drafts">
              <AccordionTrigger>What is a private draft?</AccordionTrigger>
              <AccordionContent>Changes only you see until you publish.</AccordionContent>
            </AccordionItem>
          </Accordion>
          <Empty>
            <EmptyHeader>
              <EmptyTitle>No issues in Dev yet</EmptyTitle>
              <EmptyDescription>Create the first one.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button>New issue</Button>
            </EmptyContent>
          </Empty>
        </Section>
      </main>
      <Toaster theme={document.documentElement.classList.contains("dark") ? "dark" : "light"} />
    </TooltipProvider>
  );
}
