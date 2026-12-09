# Scalengi in a Codespace

The first start takes a few minutes (usually 3 to 5) while the Codespace pulls and starts Scalengi. The terminal below shows the progress and ends with a framed block holding the address, the e-mail and the password.

## Sign in in three steps

1. **Open Scalengi.** It opens in a new browser tab when it is ready. If it did not, go to the **Ports** tab and open port **8080** (globe icon).
2. **E-mail:** `admin@scalengi.localhost`
3. **Password:** generated for this Codespace only, so nobody else knows it. Print it, with the address and the e-mail, in the terminal:

   ```bash
   python3 .devcontainer/demo.py
   ```

If Scalengi is still starting, the command waits until it is ready, then prints the framed block.

## What to try

This Codespace runs Scalengi with **Thermalis Industries**, a demo industrial group. Its diagrams, inventories and responsibilities describe a landscape built on real products, such as SAP S/4HANA, Siemens Opcenter, Salesforce and Azure.

- **Catalogs → Business processes**: open "Process a customer order", then switch to presentation mode.
- **Inventories → Applications**: SAP S/4HANA, its flows and the diagrams it appears in.
- **Catalogs → IT architecture**: the plant application view in ArchiMate and the MES context in C4.

The port is private: only your GitHub account can open it. The data lives in this Codespace and goes away when you delete it.

To install Scalengi on your own machine, follow the [README](../README.md#install).
